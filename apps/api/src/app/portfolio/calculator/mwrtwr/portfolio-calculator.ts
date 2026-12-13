import { PortfolioCalculatorExtended } from '@ghostfolio/api/app/portfolio/calculator/portfolio-calculator-extended';
import { AccumulatedValues } from '@ghostfolio/api/app/portfolio/interfaces/accumulated-values.interface';
import { DateRangeInterval } from '@ghostfolio/api/app/portfolio/interfaces/date-range-interval.interface';
import { HoldingPerformanceValuation } from '@ghostfolio/api/app/portfolio/interfaces/holding-performance-valuation.interface';
import { HoldingPerformance } from '@ghostfolio/api/app/portfolio/interfaces/holding-performance.interface';
import { InvestedCapital } from '@ghostfolio/api/app/portfolio/interfaces/invested-capital.interface';
import { PortfolioCalculatorHolding } from '@ghostfolio/api/app/portfolio/interfaces/portfolio-calculator-holding.interface';
import { PerformancePercentages } from '@ghostfolio/api/app/portfolio/types/performance-percentages.type';
import { getFactor } from '@ghostfolio/api/helper/portfolio.helper';
import {
  calculatePeriodIrr,
  calculateXirr,
  XirrCashFlow
} from '@ghostfolio/api/helper/xirr.helper';
import { ExchangeRatesByCurrency } from '@ghostfolio/api/services/exchange-rate-data/interfaces/exchange-rate-data.interface';
import { DATE_FORMAT, parseDate } from '@ghostfolio/common/helper';
import {
  AssetProfileIdentifier,
  HistoricalDataItem
} from '@ghostfolio/common/interfaces';
import { PortfolioSnapshot } from '@ghostfolio/common/models';
import { DateRange } from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Big } from 'big.js';
import { endOfDay, format, subDays } from 'date-fns';
import { mapValues, sortedLastIndex } from 'lodash-es';

import { PortfolioCalculatorActivityItem } from '../../interfaces/portfolio-calculator-activity-item.interface';

export class MwrTwrPortfolioCalculator extends PortfolioCalculatorExtended {
  private static readonly ACTIVITY_TYPES_FOR_COUNT = new Set([
    'BUY',
    'SELL',
    'STAKE'
  ]);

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

    const {
      netPerformanceInPercentage,
      netPerformanceInPercentageWithCurrencyEffect
    } = await this.getMoneyWeightedReturns({ chart: performance.chart });

    return {
      ...performance,
      netPerformanceInPercentage:
        netPerformanceInPercentage ?? performance.netPerformanceInPercentage,
      netPerformanceInPercentageWithCurrencyEffect:
        netPerformanceInPercentageWithCurrencyEffect ??
        performance.netPerformanceInPercentageWithCurrencyEffect
    };
  }

  protected calculateOverallPerformance({
    accumulatedValuesByDate,
    positions
  }: {
    accumulatedValuesByDate: { [date: string]: AccumulatedValues };
    positions: PortfolioCalculatorHolding[];
  }): PortfolioSnapshot {
    const { investedCapital, investedCapitalWithCurrencyEffect } =
      Object.values(
        this.getInvestedCapitalByDate({ accumulatedValuesByDate })
      ).at(-1) ?? {
        investedCapital: new Big(0),
        investedCapitalWithCurrencyEffect: new Big(0)
      };

    const snapshot = this.getOverallPerformance({
      investedCapital,
      investedCapitalWithCurrencyEffect,
      positions
    });

    return {
      ...snapshot,
      activitiesCount: this.activities.filter(({ type }) => {
        return MwrTwrPortfolioCalculator.ACTIVITY_TYPES_FOR_COUNT.has(type);
      }).length
    };
  }

  protected calculatePerformancePercentages({
    accumulatedValuesByDate
  }: {
    accumulatedValuesByDate: { [date: string]: AccumulatedValues };
  }): { [date: string]: PerformancePercentages } {
    const investedCapitalByDate = this.getInvestedCapitalByDate({
      accumulatedValuesByDate
    });

    // The time-weighted performance is the chained return of the sub-periods.
    // The net performance excludes the investment changes, hence its growth
    // relative to the value at the start of the sub-period is the return which
    // is independent of deposits and withdrawals.
    let timeWeightedPerformanceFactor = new Big(1);
    let timeWeightedPerformanceFactorWithCurrencyEffect = new Big(1);

    let previousNetPerformanceValue = new Big(0);
    let previousNetPerformanceValueWithCurrencyEffect = new Big(0);
    let previousTotalCurrentValue = new Big(0);
    let previousTotalCurrentValueWithCurrencyEffect = new Big(0);

    return mapValues(accumulatedValuesByDate, (accumulatedValues, date) => {
      const performancePercentages =
        this.getPerformancePercentagesOfAccumulatedValues({
          accumulatedValues,
          ...investedCapitalByDate[date]
        });

      const {
        totalCurrentValue,
        totalCurrentValueWithCurrencyEffect,
        totalNetPerformanceValue,
        totalNetPerformanceValueWithCurrencyEffect
      } = accumulatedValues;

      if (previousTotalCurrentValue.gt(0)) {
        const periodReturn = totalNetPerformanceValue
          .minus(previousNetPerformanceValue)
          .div(previousTotalCurrentValue);

        timeWeightedPerformanceFactor = timeWeightedPerformanceFactor.mul(
          periodReturn.plus(1)
        );
      }

      if (previousTotalCurrentValueWithCurrencyEffect.gt(0)) {
        const periodReturnWithCurrencyEffect =
          totalNetPerformanceValueWithCurrencyEffect
            .minus(previousNetPerformanceValueWithCurrencyEffect)
            .div(previousTotalCurrentValueWithCurrencyEffect);

        timeWeightedPerformanceFactorWithCurrencyEffect =
          timeWeightedPerformanceFactorWithCurrencyEffect.mul(
            periodReturnWithCurrencyEffect.plus(1)
          );
      }

      previousNetPerformanceValue = totalNetPerformanceValue;
      previousNetPerformanceValueWithCurrencyEffect =
        totalNetPerformanceValueWithCurrencyEffect;
      previousTotalCurrentValue = totalCurrentValue;
      previousTotalCurrentValueWithCurrencyEffect =
        totalCurrentValueWithCurrencyEffect;

      return {
        ...performancePercentages,
        timeWeightedPerformanceInPercentage: timeWeightedPerformanceFactor
          .minus(1)
          .toNumber(),
        timeWeightedPerformanceInPercentageWithCurrencyEffect:
          timeWeightedPerformanceFactorWithCurrencyEffect.minus(1).toNumber()
      };
    });
  }

  protected calculatePerformancePercentagesForDateRange({
    historicalDataItems
  }: {
    historicalDataItems: HistoricalDataItem[];
  }): { [date: string]: PerformancePercentages } {
    let investedCapital = 0;
    let investedCapitalWithCurrencyEffect = 0;

    const performancePercentagesByDate: {
      [date: string]: PerformancePercentages;
    } = {};

    for (const [index, historicalDataItem] of historicalDataItems.entries()) {
      if (index === 0) {
        investedCapital = historicalDataItem.value ?? 0;
        investedCapitalWithCurrencyEffect =
          historicalDataItem.valueWithCurrencyEffect ?? 0;
      } else {
        const investmentChange =
          (historicalDataItem.totalInvestment ?? 0) -
          (historicalDataItems[index - 1]!.totalInvestment ?? 0);

        if (investmentChange > 0) {
          investedCapital += investmentChange;
        }

        const investmentChangeWithCurrencyEffect =
          (historicalDataItem.totalInvestmentValueWithCurrencyEffect ?? 0) -
          (historicalDataItems[index - 1]!
            .totalInvestmentValueWithCurrencyEffect ?? 0);

        if (investmentChangeWithCurrencyEffect > 0) {
          investedCapitalWithCurrencyEffect +=
            investmentChangeWithCurrencyEffect;
        }
      }

      performancePercentagesByDate[historicalDataItem.date] =
        this.getPerformancePercentagesOfHistoricalDataItem({
          historicalDataItem,
          investedCapital,
          investedCapitalWithCurrencyEffect
        });
    }

    return performancePercentagesByDate;
  }

  protected getHoldingPerformance({
    chartDates,
    dataSource,
    end,
    exchangeRates,
    marketSymbolMap,
    start,
    symbol
  }: {
    chartDates: string[];
    daysUntilNextChartDate: number[];
    end: Date;
    exchangeRates: { [dateString: string]: number };
    marketSymbolMap: {
      [date: string]: { [assetProfileIdentifier: string]: Big };
    };
    start: Date;
  } & AssetProfileIdentifier): HoldingPerformance {
    const { holdingPerformance, valuation } =
      this.getMethodIndependentHoldingPerformance({
        chartDates,
        dataSource,
        end,
        exchangeRates,
        marketSymbolMap,
        start,
        symbol
      });

    if (!valuation) {
      return holdingPerformance;
    }

    const {
      activities,
      currentValues,
      currentValuesWithCurrencyEffect,
      dateRanges,
      daysInMarket,
      indexOfEndActivity,
      items
    } = valuation;

    let investedCapital =
      holdingPerformance.investmentValuesAccumulated[start.toDateString()] ??
      this.ZERO;
    let investedCapitalWithCurrencyEffect =
      holdingPerformance.investmentValuesWithCurrencyEffect[
        start.toDateString()
      ] ?? this.ZERO;

    for (let i = 0; i <= indexOfEndActivity; i += 1) {
      const item = items[i];

      if (item.transactionInvestment.gt(0)) {
        investedCapital = investedCapital.plus(item.transactionInvestment);
        investedCapitalWithCurrencyEffect =
          investedCapitalWithCurrencyEffect.plus(
            item.transactionInvestmentWithCurrencyEffect
          );
      }
    }

    const {
      investmentValuesWithCurrencyEffect:
        legacyInvestmentValuesWithCurrencyEffect,
      investmentValuesAccumulated: legacyInvestmentValuesAccumulated,
      investmentValuesAccumulatedWithCurrencyEffect:
        legacyInvestmentValuesAccumulatedWithCurrencyEffect
    } = this.getLegacyInvestmentValues({
      activities,
      indexOfEndActivity
    });

    const netPerformancePercentageWithCurrencyEffectMap: {
      [key: DateRange]: Big;
    } = {};

    const sortedCurrentValueDatesWithCurrencyEffect = Object.keys(
      currentValuesWithCurrencyEffect
    ).sort();

    for (const { dateRange, endDateString, startDateString } of dateRanges) {
      const netPerformanceWithCurrencyEffect =
        holdingPerformance.netPerformanceValuesWithCurrencyEffect[
          endDateString
        ]?.minus(
          dateRange === 'max'
            ? this.ZERO
            : (holdingPerformance.netPerformanceValuesWithCurrencyEffect[
                startDateString
              ] ?? this.ZERO)
        ) ?? this.ZERO;

      let investmentBasis = this.getValueAtDate({
        dateString: startDateString,
        sortedDates: sortedCurrentValueDatesWithCurrencyEffect,
        values: currentValuesWithCurrencyEffect
      });

      for (const item of items) {
        if (
          item.date > startDateString &&
          item.date <= endDateString &&
          item.transactionInvestmentWithCurrencyEffect.gt(0)
        ) {
          investmentBasis = investmentBasis.plus(
            item.transactionInvestmentWithCurrencyEffect
          );
        }
      }

      netPerformancePercentageWithCurrencyEffectMap[dateRange] =
        investmentBasis.gt(0)
          ? netPerformanceWithCurrencyEffect.div(investmentBasis)
          : this.ZERO;
    }

    const result = this.getHoldingPerformanceWithInvestedCapital({
      daysInMarket,
      holdingPerformance,
      investedCapital,
      investedCapitalByDateRange: {},
      investedCapitalValues: {},
      investedCapitalValuesWithCurrencyEffect: {},
      investmentValuesWithCurrencyEffect:
        legacyInvestmentValuesWithCurrencyEffect,
      investmentValuesAccumulated: legacyInvestmentValuesAccumulated,
      investmentValuesAccumulatedWithCurrencyEffect:
        legacyInvestmentValuesAccumulatedWithCurrencyEffect,
      investedCapitalWithCurrencyEffect,
      netPerformancePercentageWithCurrencyEffectMap
    });

    const { assetReturn, moneyWeightedReturnByDateRange } =
      this.getMoneyWeightedReturnsOfHolding({
        activities,
        assetReturnFallback: result.netPerformancePercentage,
        currentValues,
        currentValuesWithCurrencyEffect,
        dateRanges,
        exchangeRates,
        netPerformancePercentageWithCurrencyEffectMap
      });

    result.netPerformancePercentage = assetReturn;
    result.netPerformancePercentageWithCurrencyEffectMap =
      moneyWeightedReturnByDateRange;

    return result;
  }

  protected isAnnualized(): boolean {
    return false;
  }

  protected getPerformanceCalculationType() {
    return PerformanceCalculationType.MWRTWR;
  }

  private calculateMoneyWeightedReturn(
    cashFlows: XirrCashFlow[]
  ): number | undefined {
    return this.isAnnualized()
      ? calculateXirr({ cashFlows })
      : calculatePeriodIrr({ cashFlows });
  }

  private async getMoneyWeightedReturns({
    chart
  }: {
    chart: HistoricalDataItem[];
  }): Promise<{
    netPerformanceInPercentage?: number;
    netPerformanceInPercentageWithCurrencyEffect?: number;
  }> {
    const firstChartItem = chart[0];
    const lastChartItem = chart.at(-1);

    if (!firstChartItem || !lastChartItem) {
      return {};
    }

    const startDateString = firstChartItem.date;
    const endDateString = lastChartItem.date;

    if (startDateString === endDateString) {
      return {};
    }

    const activitiesInRange = this.getCashFlowActivitiesInRange({
      endDateString,
      startDateString
    });

    const { currentExchangeRatesByCurrency, exchangeRatesByCurrency } =
      await this.getExchangeRatesForActivities({
        activities: activitiesInRange,
        endDate: parseDate(endDateString)!,
        startDate: parseDate(startDateString)!
      });

    const todayDateString = format(new Date(), DATE_FORMAT);

    const sortedExchangeRateDates: { [currencyPair: string]: string[] } = {};
    const sortedCurrentExchangeRateDates: { [currencyPair: string]: string[] } =
      {};

    for (const currencyPair of Object.keys(exchangeRatesByCurrency)) {
      sortedExchangeRateDates[currencyPair] = Object.keys(
        exchangeRatesByCurrency[currencyPair]
      ).sort();
    }

    for (const currencyPair of Object.keys(currentExchangeRatesByCurrency)) {
      sortedCurrentExchangeRateDates[currencyPair] = Object.keys(
        currentExchangeRatesByCurrency[currencyPair]
      ).sort();
    }

    const assetCashFlows: XirrCashFlow[] = [];
    const cashFlowsWithCurrencyEffect: XirrCashFlow[] = [];

    this.addCashFlow({
      amount: -(firstChartItem.value ?? 0),
      cashFlows: assetCashFlows,
      dateString: startDateString
    });

    this.addCashFlow({
      amount: -(firstChartItem.valueWithCurrencyEffect ?? 0),
      cashFlows: cashFlowsWithCurrencyEffect,
      dateString: startDateString
    });

    for (const activity of activitiesInRange) {
      const fromCurrency = activity.assetProfile.currency!;

      const exchangeRate = this.getExchangeRateForDate({
        dateString: activity.date,
        exchangeRatesByCurrency,
        fromCurrency,
        sortedExchangeRateDates
      });

      const currentExchangeRate = this.getExchangeRateForDate({
        dateString: todayDateString,
        exchangeRatesByCurrency: currentExchangeRatesByCurrency,
        fromCurrency,
        sortedExchangeRateDates: sortedCurrentExchangeRateDates
      });

      this.addCashFlow({
        amount: this.getCashFlowAmount({
          activity,
          exchangeRate,
          feeInBaseCurrency: activity.feeInBaseCurrency.toNumber()
        }),
        cashFlows: cashFlowsWithCurrencyEffect,
        dateString: activity.date
      });

      this.addCashFlow({
        amount: this.getCashFlowAmount({
          activity,
          exchangeRate: currentExchangeRate,
          feeInBaseCurrency: activity.fee.mul(currentExchangeRate).toNumber()
        }),
        cashFlows: assetCashFlows,
        dateString: activity.date
      });
    }

    this.addCashFlow({
      amount: lastChartItem.value ?? 0,
      cashFlows: assetCashFlows,
      dateString: endDateString
    });

    this.addCashFlow({
      amount: lastChartItem.valueWithCurrencyEffect ?? 0,
      cashFlows: cashFlowsWithCurrencyEffect,
      dateString: endDateString
    });

    return {
      netPerformanceInPercentage:
        this.calculateMoneyWeightedReturn(assetCashFlows),
      netPerformanceInPercentageWithCurrencyEffect:
        this.calculateMoneyWeightedReturn(cashFlowsWithCurrencyEffect)
    };
  }

  private getCashFlowActivitiesInRange({
    endDateString,
    startDateString
  }: {
    endDateString: string;
    startDateString: string;
  }) {
    return this.activities.filter(({ date, type }) => {
      return (
        date > startDateString &&
        date <= endDateString &&
        MwrTwrPortfolioCalculator.CASH_FLOW_ACTIVITY_TYPES.has(type)
      );
    });
  }

  private async getExchangeRatesForActivities({
    activities,
    endDate,
    startDate
  }: {
    activities: PortfolioCalculatorActivityItem[];
    endDate: Date;
    startDate: Date;
  }): Promise<{
    currentExchangeRatesByCurrency: ExchangeRatesByCurrency;
    exchangeRatesByCurrency: ExchangeRatesByCurrency;
  }> {
    const foreignCurrencies = Array.from(
      new Set(
        activities
          .map(({ assetProfile }) => {
            return assetProfile.currency;
          })
          .filter((currency): currency is string => {
            return currency !== undefined && currency !== this.currency;
          })
      )
    );

    if (foreignCurrencies.length === 0) {
      return {
        currentExchangeRatesByCurrency: {},
        exchangeRatesByCurrency: {}
      };
    }

    const [exchangeRatesByCurrency, currentExchangeRatesByCurrency] =
      await Promise.all([
        this.exchangeRateDataService.getExchangeRatesByCurrency({
          currencies: foreignCurrencies,
          endDate,
          startDate,
          targetCurrency: this.currency
        }),
        this.exchangeRateDataService.getExchangeRatesByCurrency({
          currencies: foreignCurrencies,
          endDate: endOfDay(new Date()),
          startDate: subDays(new Date(), 30),
          targetCurrency: this.currency
        })
      ]);

    return { currentExchangeRatesByCurrency, exchangeRatesByCurrency };
  }

  private addCashFlow({
    amount,
    cashFlows,
    dateString
  }: {
    amount: number;
    cashFlows: XirrCashFlow[];
    dateString: string;
  }) {
    if (amount !== 0) {
      cashFlows.push({ amount, date: parseDate(dateString)! });
    }
  }

  private getCashFlowAmount({
    activity,
    exchangeRate,
    feeInBaseCurrency
  }: {
    activity: PortfolioCalculatorActivityItem;
    exchangeRate: number;
    feeInBaseCurrency: number;
  }): number {
    const amount = activity.quantity
      .mul(activity.unitPrice)
      .mul(exchangeRate)
      .toNumber();

    const cashFlowAmount =
      activity.type === 'BUY' || activity.type === 'STAKE' ? -amount : amount;

    return cashFlowAmount - feeInBaseCurrency;
  }

  private getExchangeRateForDate({
    dateString,
    exchangeRatesByCurrency,
    fromCurrency,
    sortedExchangeRateDates
  }: {
    dateString: string;
    exchangeRatesByCurrency: ExchangeRatesByCurrency;
    fromCurrency: string;
    sortedExchangeRateDates?: { [currencyPair: string]: string[] };
  }) {
    if (fromCurrency === this.currency) {
      return 1;
    }

    const currencyPair = `${fromCurrency}${this.currency}`;

    return this.getNearestExchangeRate({
      dateString,
      exchangeRates: exchangeRatesByCurrency[currencyPair],
      sortedDates: sortedExchangeRateDates?.[currencyPair]
    });
  }

  private getNearestExchangeRate({
    dateString,
    exchangeRates,
    sortedDates
  }: {
    dateString: string;
    exchangeRates: { [dateString: string]: number } | undefined;
    sortedDates?: string[];
  }): number {
    if (!exchangeRates) {
      return 1;
    }

    if (exchangeRates[dateString] !== undefined) {
      return exchangeRates[dateString];
    }

    const dates = sortedDates ?? Object.keys(exchangeRates).sort();
    const index = sortedLastIndex(dates, dateString);

    if (index > 0) {
      return exchangeRates[dates[index - 1]];
    }

    return dates.length > 0 ? exchangeRates[dates[0]] : 1;
  }

  private getMoneyWeightedReturnOfHolding({
    activities,
    currentValueDates,
    currentValues,
    endDateString,
    exchangeRateDates,
    exchangeRates,
    startDateString,
    withCurrencyEffect
  }: {
    activities: PortfolioCalculatorActivityItem[];
    currentValueDates: string[];
    currentValues: { [date: string]: Big };
    endDateString: string;
    exchangeRateDates: string[];
    exchangeRates: { [dateString: string]: number };
    startDateString: string;
    withCurrencyEffect: boolean;
  }) {
    const cashFlows: XirrCashFlow[] = [];
    const currentDateString = format(new Date(), DATE_FORMAT);

    const valueAtStartDate = this.getValueAtDate({
      dateString: startDateString,
      sortedDates: currentValueDates,
      values: currentValues
    });

    if (valueAtStartDate.gt(0)) {
      cashFlows.push({
        amount: -valueAtStartDate.toNumber(),
        date: parseDate(startDateString)!
      });
    }

    for (const activity of activities) {
      if (
        activity.itemType ||
        !MwrTwrPortfolioCalculator.CASH_FLOW_ACTIVITY_TYPES.has(activity.type)
      ) {
        continue;
      }

      const exchangeRate = this.getNearestExchangeRate({
        dateString: withCurrencyEffect ? activity.date : currentDateString,
        exchangeRates,
        sortedDates: exchangeRateDates
      });

      this.addCashFlow({
        amount: this.getCashFlowAmount({
          activity,
          exchangeRate,
          feeInBaseCurrency: activity.fee.mul(exchangeRate).toNumber()
        }),
        cashFlows,
        dateString: activity.date
      });
    }

    const valueAtEndDate = this.getValueAtDate({
      dateString: endDateString,
      sortedDates: currentValueDates,
      values: currentValues
    });

    if (valueAtEndDate.gt(0)) {
      cashFlows.push({
        amount: valueAtEndDate.toNumber(),
        date: parseDate(endDateString)!
      });
    }

    return this.calculateMoneyWeightedReturn(cashFlows);
  }

  private getMoneyWeightedReturnsOfHolding({
    activities,
    assetReturnFallback,
    currentValues,
    currentValuesWithCurrencyEffect,
    dateRanges,
    exchangeRates,
    netPerformancePercentageWithCurrencyEffectMap
  }: {
    activities: PortfolioCalculatorActivityItem[];
    assetReturnFallback: Big;
    currentValues: { [date: string]: Big };
    currentValuesWithCurrencyEffect: { [date: string]: Big };
    dateRanges: DateRangeInterval[];
    exchangeRates: { [dateString: string]: number };
    netPerformancePercentageWithCurrencyEffectMap: { [key: DateRange]: Big };
  }): {
    assetReturn: Big;
    moneyWeightedReturnByDateRange: { [key: DateRange]: Big };
  } {
    const moneyWeightedReturnByDateRange: { [key: DateRange]: Big } = {};

    const currentValueDates = Object.keys(currentValues).sort();
    const currentValueDatesWithCurrencyEffect = Object.keys(
      currentValuesWithCurrencyEffect
    ).sort();
    const exchangeRateDates = exchangeRates
      ? Object.keys(exchangeRates).sort()
      : [];
    const activityDates = activities.map(({ date }) => {
      return date;
    });

    let assetReturn: Big | undefined;

    for (const { dateRange, endDateString, startDateString } of dateRanges) {
      const activitiesInRange = activities.slice(
        sortedLastIndex(activityDates, startDateString),
        sortedLastIndex(activityDates, endDateString)
      );

      const withCurrencyEffectReturn = this.getMoneyWeightedReturnOfHolding({
        activities: activitiesInRange,
        currentValueDates: currentValueDatesWithCurrencyEffect,
        currentValues: currentValuesWithCurrencyEffect,
        endDateString,
        exchangeRateDates,
        exchangeRates,
        startDateString,
        withCurrencyEffect: true
      });

      moneyWeightedReturnByDateRange[dateRange] =
        withCurrencyEffectReturn === undefined
          ? this.isAnnualized()
            ? this.ZERO
            : (netPerformancePercentageWithCurrencyEffectMap[dateRange] ??
              this.ZERO)
          : new Big(withCurrencyEffectReturn);

      if (dateRange === 'max') {
        const assetReturnOfHolding = this.getMoneyWeightedReturnOfHolding({
          activities: activitiesInRange,
          currentValueDates,
          currentValues,
          endDateString,
          exchangeRateDates,
          exchangeRates,
          startDateString,
          withCurrencyEffect: false
        });

        assetReturn =
          assetReturnOfHolding === undefined
            ? this.isAnnualized()
              ? this.ZERO
              : assetReturnFallback
            : new Big(assetReturnOfHolding);
      }
    }

    return {
      assetReturn: assetReturn ?? this.ZERO,
      moneyWeightedReturnByDateRange
    };
  }

  private getValueAtDate({
    dateString,
    sortedDates,
    values
  }: {
    dateString: string;
    sortedDates?: string[];
    values: { [date: string]: Big };
  }): Big {
    const dates = sortedDates ?? Object.keys(values).sort();
    const index = sortedLastIndex(dates, dateString);

    return index > 0 ? (values[dates[index - 1]] ?? this.ZERO) : this.ZERO;
  }

  private getInvestedCapitalByDate({
    accumulatedValuesByDate
  }: {
    accumulatedValuesByDate: { [date: string]: AccumulatedValues };
  }) {
    let investedCapital = new Big(0);
    let investedCapitalWithCurrencyEffect = new Big(0);
    let previousTotalInvestmentValue = new Big(0);
    let previousTotalInvestmentValueWithCurrencyEffect = new Big(0);

    const investedCapitalByDate: { [date: string]: InvestedCapital } = {};

    for (const [
      date,
      { totalInvestmentValue, totalInvestmentValueWithCurrencyEffect }
    ] of Object.entries(accumulatedValuesByDate)) {
      const investmentChange = totalInvestmentValue.minus(
        previousTotalInvestmentValue
      );

      if (investmentChange.gt(0)) {
        investedCapital = investedCapital.plus(investmentChange);
      }

      const investmentChangeWithCurrencyEffect =
        totalInvestmentValueWithCurrencyEffect.minus(
          previousTotalInvestmentValueWithCurrencyEffect
        );

      if (investmentChangeWithCurrencyEffect.gt(0)) {
        investedCapitalWithCurrencyEffect =
          investedCapitalWithCurrencyEffect.plus(
            investmentChangeWithCurrencyEffect
          );
      }

      previousTotalInvestmentValue = totalInvestmentValue;
      previousTotalInvestmentValueWithCurrencyEffect =
        totalInvestmentValueWithCurrencyEffect;

      investedCapitalByDate[date] = {
        investedCapital,
        investedCapitalWithCurrencyEffect
      };
    }

    return investedCapitalByDate;
  }

  private getLegacyInvestmentValues({
    activities,
    indexOfEndActivity
  }: {
    activities: HoldingPerformanceValuation['activities'];
    indexOfEndActivity: number;
  }) {
    const investmentValuesWithCurrencyEffect: {
      [date: string]: Big;
    } = {};

    const investmentValuesAccumulated: {
      [date: string]: Big;
    } = {};

    const investmentValuesAccumulatedWithCurrencyEffect: {
      [date: string]: Big;
    } = {};

    let totalUnits = this.ZERO;
    let totalInvestment = this.ZERO;
    let totalInvestmentWithCurrencyEffect = this.ZERO;

    for (let i = 0; i <= indexOfEndActivity; i += 1) {
      const activity = activities[i];

      if (activity.type === 'BUY') {
        investmentValuesWithCurrencyEffect[activity.date] = (
          investmentValuesWithCurrencyEffect[activity.date] ?? this.ZERO
        ).plus(
          activity.quantity.mul(
            activity.unitPriceInBaseCurrencyWithCurrencyEffect ?? this.ZERO
          )
        );

        totalInvestment = totalInvestment.plus(
          activity.quantity.mul(activity.unitPriceInBaseCurrency ?? this.ZERO)
        );

        totalInvestmentWithCurrencyEffect =
          totalInvestmentWithCurrencyEffect.plus(
            activity.quantity.mul(
              activity.unitPriceInBaseCurrencyWithCurrencyEffect ?? this.ZERO
            )
          );
      } else if (activity.type === 'SELL' && totalUnits.gt(0)) {
        const investmentChange = this.getInvestmentChangeOfSellTransaction({
          activity,
          totalInvestment,
          totalUnits
        });
        const investmentChangeWithCurrencyEffect =
          this.getInvestmentChangeOfSellTransaction({
            activity,
            totalInvestment: totalInvestmentWithCurrencyEffect,
            totalUnits
          });

        investmentValuesWithCurrencyEffect[activity.date] = (
          investmentValuesWithCurrencyEffect[activity.date] ?? this.ZERO
        ).plus(investmentChangeWithCurrencyEffect);

        totalInvestment = totalInvestment.plus(investmentChange);

        totalInvestmentWithCurrencyEffect =
          totalInvestmentWithCurrencyEffect.plus(
            investmentChangeWithCurrencyEffect
          );
      }

      totalUnits = totalUnits.plus(
        activity.quantity.mul(getFactor(activity.type))
      );

      if (totalUnits.eq(0)) {
        totalInvestment = this.ZERO;
        totalInvestmentWithCurrencyEffect = this.ZERO;
      } else if (totalInvestment.lt(0)) {
        totalInvestment = this.ZERO;
      } else if (totalInvestmentWithCurrencyEffect.lt(0)) {
        totalInvestmentWithCurrencyEffect = this.ZERO;
      }

      investmentValuesAccumulated[activity.date] = totalInvestment;
      investmentValuesAccumulatedWithCurrencyEffect[activity.date] =
        totalInvestmentWithCurrencyEffect;
    }

    return {
      investmentValuesWithCurrencyEffect,
      investmentValuesAccumulated,
      investmentValuesAccumulatedWithCurrencyEffect
    };
  }

  private getInvestmentChangeOfSellTransaction({
    activity,
    totalInvestment,
    totalUnits
  }: {
    activity: PortfolioCalculatorActivityItem;
    totalInvestment: Big;
    totalUnits: Big;
  }): Big {
    return activity.quantity
      .mul(totalInvestment.div(totalUnits))
      .mul(getFactor(activity.type));
  }

  protected override getHoldingPerformanceWithInvestedCapital({
    daysInMarket,
    holdingPerformance,
    investedCapital,
    investedCapitalValues,
    investedCapitalValuesWithCurrencyEffect,
    investmentValuesWithCurrencyEffect,
    investmentValuesAccumulated,
    investmentValuesAccumulatedWithCurrencyEffect,
    investedCapitalWithCurrencyEffect,
    netPerformancePercentageWithCurrencyEffectMap
  }: {
    daysInMarket: number;
    holdingPerformance: HoldingPerformance;
    investedCapital: Big;
    investedCapitalByDateRange: { [key: DateRange]: Big };
    investedCapitalValues: { [date: string]: Big };
    investedCapitalValuesWithCurrencyEffect: { [date: string]: Big };
    investmentValuesWithCurrencyEffect: { [date: string]: Big };
    investmentValuesAccumulated: { [date: string]: Big };
    investmentValuesAccumulatedWithCurrencyEffect: { [date: string]: Big };
    investedCapitalWithCurrencyEffect: Big;
    netPerformancePercentageWithCurrencyEffectMap: { [key: DateRange]: Big };
  }): HoldingPerformance {
    const result = { ...holdingPerformance };

    for (const [date, value] of Object.entries(investedCapitalValues)) {
      result.averageInvestmentValues[date] = value;
    }

    for (const [date, value] of Object.entries(
      investedCapitalValuesWithCurrencyEffect
    )) {
      result.averageInvestmentValuesWithCurrencyEffect[date] = value;
    }

    result.investmentValuesAccumulated = investmentValuesAccumulated;
    result.investmentValuesAccumulatedWithCurrencyEffect =
      investmentValuesAccumulatedWithCurrencyEffect;
    result.investmentValuesWithCurrencyEffect =
      investmentValuesWithCurrencyEffect;

    result.averageInvestment = investedCapital;
    result.averageInvestmentWithCurrencyEffect =
      investedCapitalWithCurrencyEffect;
    result.dividendYieldPercent = this.getDividendYieldPercent({
      daysInMarket,
      dividendInBaseCurrency: result.totalDividendInBaseCurrency,
      investedCapital
    });
    result.dividendYieldPercentWithCurrencyEffect =
      this.getDividendYieldPercent({
        daysInMarket,
        dividendInBaseCurrency: result.totalDividendInBaseCurrency,
        investedCapital: investedCapitalWithCurrencyEffect
      });
    result.netPerformancePercentage = investedCapital.gt(0)
      ? result.netPerformance.div(investedCapital)
      : this.ZERO;
    result.grossPerformancePercentage = investedCapital.gt(0)
      ? result.grossPerformance.div(investedCapital)
      : this.ZERO;
    result.grossPerformancePercentageWithCurrencyEffect =
      investedCapitalWithCurrencyEffect.gt(0)
        ? result.grossPerformanceWithCurrencyEffect.div(
            investedCapitalWithCurrencyEffect
          )
        : this.ZERO;
    result.netPerformancePercentageWithCurrencyEffectMap =
      netPerformancePercentageWithCurrencyEffectMap;

    return result;
  }
}
