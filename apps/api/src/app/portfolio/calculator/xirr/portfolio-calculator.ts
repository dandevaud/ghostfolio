import { RoiTwrPortfolioCalculator } from '@ghostfolio/api/app/portfolio/calculator/roitwr/portfolio-calculator';
import { HoldingPerformance } from '@ghostfolio/api/app/portfolio/interfaces/holding-performance.interface';
import { PortfolioCalculatorActivityItem } from '@ghostfolio/api/app/portfolio/interfaces/portfolio-calculator-activity-item.interface';
import {
  calculateXirr,
  XirrCashFlow
} from '@ghostfolio/api/helper/xirr.helper';
import { ExchangeRatesByCurrency } from '@ghostfolio/api/services/exchange-rate-data/interfaces/exchange-rate-data.interface';
import { parseDate } from '@ghostfolio/common/helper';
import {
  AssetProfileIdentifier,
  HistoricalDataItem
} from '@ghostfolio/common/interfaces';
import { DateRange } from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Big } from 'big.js';
import { differenceInDays } from 'date-fns';

export class XirrPortfolioCalculator extends RoiTwrPortfolioCalculator {
  private static readonly CASH_FLOW_ACTIVITY_TYPES = new Set([
    'BUY',
    'DIVIDEND',
    'SELL',
    'STAKE'
  ]);

  public override async getPerformance({
    end,
    start
  }: {
    end: Date;
    start: Date;
  }) {
    const performance = await super.getPerformance({ end, start });

    const periodReturn = await this.getPeriodReturn({
      chart: performance.chart
    });

    if (periodReturn === undefined) {
      return performance;
    }

    return {
      ...performance,
      netPerformanceInPercentage: periodReturn,
      netPerformanceInPercentageWithCurrencyEffect: periodReturn
    };
  }

  protected override getPerformanceCalculationType() {
    return PerformanceCalculationType.XIRR;
  }

  protected override getHoldingPerformance(
    params: {
      chartDates: string[];
      daysUntilNextChartDate: number[];
      end: Date;
      exchangeRates: { [dateString: string]: number };
      marketSymbolMap: {
        [date: string]: { [assetProfileIdentifier: string]: Big };
      };
      start: Date;
    } & AssetProfileIdentifier
  ): HoldingPerformance {
    const holdingPerformance = super.getHoldingPerformance(params);

    const { valuation } = this.getMethodIndependentHoldingPerformance(params);

    if (!valuation) {
      return holdingPerformance;
    }

    const { activities, currentValuesWithCurrencyEffect, dateRanges } =
      valuation;

    const netPerformancePercentageWithCurrencyEffectMap: {
      [key: DateRange]: Big;
    } = {};

    for (const { dateRange, endDateString, startDateString } of dateRanges) {
      const periodReturn = this.getPeriodReturnOfHolding({
        activities,
        currentValuesWithCurrencyEffect,
        endDateString,
        exchangeRates: params.exchangeRates,
        startDateString
      });

      netPerformancePercentageWithCurrencyEffectMap[dateRange] =
        periodReturn === undefined ? this.ZERO : new Big(periodReturn);
    }

    return {
      ...holdingPerformance,
      netPerformancePercentage:
        netPerformancePercentageWithCurrencyEffectMap['max'] ?? this.ZERO,
      netPerformancePercentageWithCurrencyEffectMap
    };
  }

  private async getPeriodReturn({ chart }: { chart: HistoricalDataItem[] }) {
    const firstChartItem = chart[0];
    const lastChartItem = chart.at(-1);

    if (!firstChartItem || !lastChartItem) {
      return undefined;
    }

    const startDateString = firstChartItem.date;
    const endDateString = lastChartItem.date;

    if (startDateString === endDateString) {
      return undefined;
    }

    const cashFlows: XirrCashFlow[] = [];

    const initialValue = firstChartItem.valueWithCurrencyEffect ?? 0;

    if (initialValue > 0) {
      cashFlows.push({
        amount: -initialValue,
        date: parseDate(startDateString)
      });
    }

    const activitiesInRange = this.activities.filter(({ date, type }) => {
      return (
        date > startDateString &&
        date <= endDateString &&
        XirrPortfolioCalculator.CASH_FLOW_ACTIVITY_TYPES.has(type)
      );
    });

    if (activitiesInRange.length > 0) {
      const foreignCurrencies = Array.from(
        new Set(
          activitiesInRange
            .map(({ assetProfile }) => {
              return assetProfile.currency;
            })
            .filter((currency) => {
              return currency !== this.currency;
            })
        )
      );

      const exchangeRatesByCurrency: ExchangeRatesByCurrency =
        foreignCurrencies.length > 0
          ? await this.exchangeRateDataService.getExchangeRatesByCurrency({
              currencies: foreignCurrencies,
              endDate: parseDate(endDateString),
              startDate: parseDate(startDateString),
              targetCurrency: this.currency
            })
          : {};

      for (const activity of activitiesInRange) {
        const exchangeRate = this.getExchangeRateForDate({
          dateString: activity.date,
          exchangeRatesByCurrency,
          fromCurrency: activity.assetProfile.currency
        });

        const amountInBaseCurrency =
          activity.quantity.mul(activity.unitPrice).toNumber() * exchangeRate;

        const feeInBaseCurrency = activity.feeInBaseCurrency.toNumber();

        let cashFlowAmount = 0;

        if (activity.type === 'BUY' || activity.type === 'STAKE') {
          cashFlowAmount = -amountInBaseCurrency;
        } else if (activity.type === 'DIVIDEND' || activity.type === 'SELL') {
          cashFlowAmount = amountInBaseCurrency;
        }

        cashFlowAmount -= feeInBaseCurrency;

        if (cashFlowAmount !== 0) {
          cashFlows.push({
            amount: cashFlowAmount,
            date: parseDate(activity.date)
          });
        }
      }
    }

    if (lastChartItem.valueWithCurrencyEffect > 0) {
      cashFlows.push({
        amount: lastChartItem.valueWithCurrencyEffect,
        date: parseDate(endDateString)
      });
    }

    const annualizedReturn = calculateXirr({ cashFlows });

    if (annualizedReturn === undefined) {
      return undefined;
    }

    return this.toPeriodReturn({
      annualizedReturn,
      cashFlows
    });
  }

  private getExchangeRateForDate({
    dateString,
    exchangeRatesByCurrency,
    fromCurrency
  }: {
    dateString: string;
    exchangeRatesByCurrency: ExchangeRatesByCurrency;
    fromCurrency: string;
  }) {
    if (fromCurrency === this.currency) {
      return 1;
    }

    const exchangeRates =
      exchangeRatesByCurrency[`${fromCurrency}${this.currency}`] ?? {};

    if (exchangeRates[dateString]) {
      return exchangeRates[dateString];
    }

    const sortedDates = Object.keys(exchangeRates).sort();

    for (let i = sortedDates.length - 1; i >= 0; i -= 1) {
      if (sortedDates[i] <= dateString) {
        return exchangeRates[sortedDates[i]];
      }
    }

    return sortedDates.length > 0 ? exchangeRates[sortedDates[0]] : 1;
  }

  private getPeriodReturnOfHolding({
    activities,
    currentValuesWithCurrencyEffect,
    endDateString,
    exchangeRates,
    startDateString
  }: {
    activities: PortfolioCalculatorActivityItem[];
    currentValuesWithCurrencyEffect: { [date: string]: Big };
    endDateString: string;
    exchangeRates: { [dateString: string]: number };
    startDateString: string;
  }) {
    const cashFlows: XirrCashFlow[] = [];

    const valueAtStartDate = this.getValueOfHoldingAtDate({
      currentValuesWithCurrencyEffect,
      dateString: startDateString
    });

    if (valueAtStartDate.gt(0)) {
      cashFlows.push({
        amount: -valueAtStartDate.toNumber(),
        date: parseDate(startDateString)
      });
    }

    for (const activity of activities) {
      if (
        activity.itemType ||
        activity.date <= startDateString ||
        activity.date > endDateString ||
        !XirrPortfolioCalculator.CASH_FLOW_ACTIVITY_TYPES.has(activity.type)
      ) {
        continue;
      }

      const exchangeRate = this.getExchangeRateOfHolding({
        dateString: activity.date,
        exchangeRates
      });

      const amount = activity.quantity
        .mul(activity.unitPrice)
        .mul(exchangeRate)
        .toNumber();

      const fee = activity.fee.mul(exchangeRate).toNumber();

      let cashFlowAmount =
        activity.type === 'BUY' || activity.type === 'STAKE' ? -amount : amount;

      cashFlowAmount -= fee;

      if (cashFlowAmount !== 0) {
        cashFlows.push({
          amount: cashFlowAmount,
          date: parseDate(activity.date)
        });
      }
    }

    const valueAtEndDate = this.getValueOfHoldingAtDate({
      currentValuesWithCurrencyEffect,
      dateString: endDateString
    });

    if (valueAtEndDate.gt(0)) {
      cashFlows.push({
        amount: valueAtEndDate.toNumber(),
        date: parseDate(endDateString)
      });
    }

    const annualizedReturn = calculateXirr({ cashFlows });

    if (annualizedReturn === undefined) {
      return undefined;
    }

    return this.toPeriodReturn({
      annualizedReturn,
      cashFlows
    });
  }

  private toPeriodReturn({
    annualizedReturn,
    cashFlows
  }: {
    annualizedReturn: number;
    cashFlows: XirrCashFlow[];
  }) {
    const timestamps = cashFlows.map(({ date }) => {
      return date.getTime();
    });

    const years =
      differenceInDays(
        new Date(Math.max(...timestamps)),
        new Date(Math.min(...timestamps))
      ) / 365;

    return Math.pow(1 + annualizedReturn, years) - 1;
  }

  private getExchangeRateOfHolding({
    dateString,
    exchangeRates
  }: {
    dateString: string;
    exchangeRates: { [dateString: string]: number };
  }) {
    if (!exchangeRates) {
      return 1;
    }

    if (exchangeRates[dateString] !== undefined) {
      return exchangeRates[dateString];
    }

    const sortedDates = Object.keys(exchangeRates).sort();

    for (let i = sortedDates.length - 1; i >= 0; i -= 1) {
      if (sortedDates[i] <= dateString) {
        return exchangeRates[sortedDates[i]];
      }
    }

    return sortedDates.length > 0 ? exchangeRates[sortedDates[0]] : 1;
  }

  private getValueOfHoldingAtDate({
    currentValuesWithCurrencyEffect,
    dateString
  }: {
    currentValuesWithCurrencyEffect: { [date: string]: Big };
    dateString: string;
  }) {
    const latestDate = Object.keys(currentValuesWithCurrencyEffect)
      .filter((date) => {
        return date <= dateString;
      })
      .sort()
      .at(-1);

    return latestDate
      ? (currentValuesWithCurrencyEffect[latestDate] ?? this.ZERO)
      : this.ZERO;
  }
}
