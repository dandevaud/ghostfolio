import { PortfolioCalculatorExtended } from '@ghostfolio/api/app/portfolio/calculator/portfolio-calculator-extended';
import { AccumulatedValues } from '@ghostfolio/api/app/portfolio/interfaces/accumulated-values.interface';
import { AverageInvestmentItem } from '@ghostfolio/api/app/portfolio/interfaces/average-investment-item.interface';
import { HoldingPerformance } from '@ghostfolio/api/app/portfolio/interfaces/holding-performance.interface';
import { PortfolioCalculatorHolding } from '@ghostfolio/api/app/portfolio/interfaces/portfolio-calculator-holding.interface';
import { WeightedInvestment } from '@ghostfolio/api/app/portfolio/interfaces/weighted-investment.interface';
import { PerformancePercentages } from '@ghostfolio/api/app/portfolio/types/performance-percentages.type';
import { getFactor } from '@ghostfolio/api/helper/portfolio.helper';
import { DATE_FORMAT, getSum, parseDate } from '@ghostfolio/common/helper';
import {
  AssetProfileIdentifier,
  HistoricalDataItem
} from '@ghostfolio/common/interfaces';
import { PortfolioSnapshot } from '@ghostfolio/common/models';
import { DateRange } from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Big } from 'big.js';
import { differenceInDays, format } from 'date-fns';
import { mapValues, sortedIndex } from 'lodash-es';

import { HoldingValuationItem } from '../../interfaces/holding-valuation-item.interface';
import { HoldingValuation } from '../../interfaces/holding-valuation.interface';
import { PortfolioCalculatorActivityItem } from '../../interfaces/portfolio-calculator-activity-item.interface';

export class RoaiPortfolioCalculator extends PortfolioCalculatorExtended {
  protected calculateOverallPerformance({
    positions
  }: {
    accumulatedValuesByDate: { [date: string]: AccumulatedValues };
    positions: PortfolioCalculatorHolding[];
  }): PortfolioSnapshot {
    // The invested capital of the portfolio is the sum of the average
    // investments of the holdings
    const positionsIncludedInPerformance = positions.filter(
      ({ includeInPerformance }) => {
        return includeInPerformance;
      }
    );

    return this.getOverallPerformance({
      positions,
      investedCapital: getSum(
        positionsIncludedInPerformance.map(({ averageInvestment }) => {
          return averageInvestment;
        })
      ),
      investedCapitalWithCurrencyEffect: getSum(
        positionsIncludedInPerformance.map(
          ({ averageInvestmentWithCurrencyEffect }) => {
            return averageInvestmentWithCurrencyEffect;
          }
        )
      )
    });
  }

  protected override getHoldingValuation({
    activities,
    exchangeRates,
    unitPriceAtStartDate
  }: {
    activities: PortfolioCalculatorActivityItem[];
    exchangeRates: { [dateString: string]: number };
    unitPriceAtStartDate: Big | undefined;
  }): HoldingValuation {
    const currentExchangeRate = exchangeRates[format(new Date(), DATE_FORMAT)];
    const currentValues: { [date: string]: Big } = {};
    const currentValuesWithCurrencyEffect: { [date: string]: Big } = {};
    const dividendValuesWithCurrencyEffect: { [date: string]: Big } = {};
    let dividends = new Big(0);
    let dividendsAtStartDateWithCurrencyEffect = new Big(0);
    let dividendsWithCurrencyEffect = new Big(0);
    let fees = new Big(0);
    let feesAtStartDate = new Big(0);
    let feesAtStartDateWithCurrencyEffect = new Big(0);
    let feesWithCurrencyEffect = new Big(0);
    let grossPerformance = new Big(0);
    let grossPerformanceWithCurrencyEffect = new Big(0);
    let grossPerformanceAtStartDate = new Big(0);
    let grossPerformanceAtStartDateWithCurrencyEffect = new Big(0);
    let grossPerformanceFromSells = new Big(0);
    let grossPerformanceFromSellsWithCurrencyEffect = new Big(0);
    let initialValue: Big | undefined;
    const investmentValuesAccumulated: { [date: string]: Big } = {};

    const investmentValuesAccumulatedWithCurrencyEffect: {
      [date: string]: Big;
    } = {};

    const investmentValuesWithCurrencyEffect: { [date: string]: Big } = {};
    const items: HoldingValuationItem[] = [];
    let lastAveragePrice = new Big(0);
    let lastAveragePriceWithCurrencyEffect = new Big(0);
    const netPerformanceValues: { [date: string]: Big } = {};
    const netPerformanceValuesWithCurrencyEffect: { [date: string]: Big } = {};
    let totalInvestment = new Big(0);
    let totalInvestmentFromBuyTransactions = new Big(0);
    let totalInvestmentFromBuyTransactionsWithCurrencyEffect = new Big(0);
    let totalInvestmentWithCurrencyEffect = new Big(0);
    let totalQuantity = new Big(0);
    let totalQuantityFromBuyTransactions = new Big(0);

    const indexOfStartActivity = activities.findIndex(({ itemType }) => {
      return itemType === 'start';
    });

    const indexOfEndActivity = activities.findIndex(({ itemType }) => {
      return itemType === 'end';
    });

    for (let i = 0; i < activities.length; i += 1) {
      const activity = activities[i];

      if (PortfolioCalculatorExtended.ENABLE_LOGGING) {
        console.log();
        console.log();
        console.log(
          i + 1,
          activity.date,
          activity.type,
          activity.itemType ? `(${activity.itemType})` : ''
        );
      }

      const exchangeRateAtActivityDate = exchangeRates[activity.date];

      if (activity.itemType === 'price') {
        this.applyPricePoint({
          activity,
          currentExchangeRate,
          currentValues,
          currentValuesWithCurrencyEffect,
          dividendValuesWithCurrencyEffect,
          dividends,
          dividendsAtStartDateWithCurrencyEffect,
          dividendsWithCurrencyEffect,
          exchangeRateAtActivityDate,
          fees,
          feesAtStartDate,
          feesAtStartDateWithCurrencyEffect,
          feesWithCurrencyEffect,
          grossPerformanceAtStartDate,
          grossPerformanceAtStartDateWithCurrencyEffect,
          grossPerformanceFromSells,
          grossPerformanceFromSellsWithCurrencyEffect,
          investmentValuesAccumulated,
          investmentValuesAccumulatedWithCurrencyEffect,
          investmentValuesWithCurrencyEffect,
          items,
          netPerformanceValues,
          netPerformanceValuesWithCurrencyEffect,
          totalInvestment,
          totalInvestmentWithCurrencyEffect,
          totalQuantity
        });

        continue;
      }

      if (activity.itemType === 'start') {
        // Take the unit price of the activity as the market price if there are no
        // activities of this symbol before the start date
        activity.unitPrice =
          indexOfStartActivity === 0
            ? activities[i + 1]!.unitPrice
            : unitPriceAtStartDate!;
      }

      if (activity.fee) {
        activity.feeInBaseCurrency = activity.fee.mul(currentExchangeRate ?? 1);
        activity.feeInBaseCurrencyWithCurrencyEffect = activity.fee.mul(
          exchangeRateAtActivityDate ?? 1
        );
      }

      const unitPrice = ['BUY', 'SELL'].includes(activity.type)
        ? activity.unitPrice
        : activity.unitPriceFromMarketData;

      if (unitPrice) {
        activity.unitPriceInBaseCurrency = unitPrice.mul(
          currentExchangeRate ?? 1
        );

        activity.unitPriceInBaseCurrencyWithCurrencyEffect = unitPrice.mul(
          exchangeRateAtActivityDate ?? 1
        );
      }

      const marketPriceInBaseCurrency =
        activity.unitPriceFromMarketData?.mul(currentExchangeRate ?? 1) ??
        new Big(0);
      const marketPriceInBaseCurrencyWithCurrencyEffect =
        activity.unitPriceFromMarketData?.mul(
          exchangeRateAtActivityDate ?? 1
        ) ?? new Big(0);

      const valueOfInvestmentBeforeTransaction = totalQuantity.mul(
        marketPriceInBaseCurrency
      );

      const valueOfInvestmentBeforeTransactionWithCurrencyEffect =
        totalQuantity.mul(marketPriceInBaseCurrencyWithCurrencyEffect);

      let transactionInvestment = new Big(0);
      let transactionInvestmentWithCurrencyEffect = new Big(0);

      if (activity.type === 'BUY') {
        transactionInvestment = activity.quantity
          .mul(activity.unitPriceInBaseCurrency!)
          .mul(getFactor(activity.type));

        transactionInvestmentWithCurrencyEffect = activity.quantity
          .mul(activity.unitPriceInBaseCurrencyWithCurrencyEffect!)
          .mul(getFactor(activity.type));

        totalQuantityFromBuyTransactions =
          totalQuantityFromBuyTransactions.plus(activity.quantity);

        totalInvestmentFromBuyTransactions =
          totalInvestmentFromBuyTransactions.plus(transactionInvestment);

        totalInvestmentFromBuyTransactionsWithCurrencyEffect =
          totalInvestmentFromBuyTransactionsWithCurrencyEffect.plus(
            transactionInvestmentWithCurrencyEffect
          );
      } else if (activity.type === 'SELL') {
        if (totalQuantity.gt(0)) {
          const remainingQuantity = totalQuantity.minus(activity.quantity);

          transactionInvestment = totalInvestment
            .mul(remainingQuantity)
            .div(totalQuantity)
            .minus(totalInvestment);

          transactionInvestmentWithCurrencyEffect =
            totalInvestmentWithCurrencyEffect
              .mul(remainingQuantity)
              .div(totalQuantity)
              .minus(totalInvestmentWithCurrencyEffect);
        }
      }

      if (PortfolioCalculatorExtended.ENABLE_LOGGING) {
        console.log('activity.quantity', activity.quantity.toNumber());
        console.log('transactionInvestment', transactionInvestment.toNumber());

        console.log(
          'transactionInvestmentWithCurrencyEffect',
          transactionInvestmentWithCurrencyEffect.toNumber()
        );
      }

      const totalInvestmentBeforeTransaction = totalInvestment;

      const totalInvestmentBeforeTransactionWithCurrencyEffect =
        totalInvestmentWithCurrencyEffect;

      totalInvestment = totalInvestment.plus(transactionInvestment);

      totalInvestmentWithCurrencyEffect =
        totalInvestmentWithCurrencyEffect.plus(
          transactionInvestmentWithCurrencyEffect
        );

      if (i >= indexOfStartActivity && !initialValue) {
        if (
          i === indexOfStartActivity &&
          !valueOfInvestmentBeforeTransaction.eq(0)
        ) {
          initialValue = valueOfInvestmentBeforeTransaction;
        } else if (transactionInvestment.gt(0)) {
          initialValue = transactionInvestment;
        }
      }

      fees = fees.plus(activity.feeInBaseCurrency ?? 0);

      feesWithCurrencyEffect = feesWithCurrencyEffect.plus(
        activity.feeInBaseCurrencyWithCurrencyEffect ?? 0
      );

      totalQuantity = totalQuantity.plus(
        activity.quantity.mul(getFactor(activity.type))
      );

      const valueOfInvestment = totalQuantity.mul(marketPriceInBaseCurrency);

      const valueOfInvestmentWithCurrencyEffect = totalQuantity.mul(
        marketPriceInBaseCurrencyWithCurrencyEffect
      );

      const grossPerformanceFromSell =
        activity.type === 'SELL'
          ? activity
              .unitPriceInBaseCurrency!.minus(lastAveragePrice)
              .mul(activity.quantity)
          : new Big(0);

      const grossPerformanceFromSellWithCurrencyEffect =
        activity.type === 'SELL'
          ? activity
              .unitPriceInBaseCurrencyWithCurrencyEffect!.minus(
                lastAveragePriceWithCurrencyEffect
              )
              .mul(activity.quantity)
          : new Big(0);

      grossPerformanceFromSells = grossPerformanceFromSells.plus(
        grossPerformanceFromSell
      );

      grossPerformanceFromSellsWithCurrencyEffect =
        grossPerformanceFromSellsWithCurrencyEffect.plus(
          grossPerformanceFromSellWithCurrencyEffect
        );

      lastAveragePrice = totalQuantityFromBuyTransactions.eq(0)
        ? new Big(0)
        : totalInvestmentFromBuyTransactions.div(
            totalQuantityFromBuyTransactions
          );

      lastAveragePriceWithCurrencyEffect = totalQuantityFromBuyTransactions.eq(
        0
      )
        ? new Big(0)
        : totalInvestmentFromBuyTransactionsWithCurrencyEffect.div(
            totalQuantityFromBuyTransactions
          );

      if (totalQuantity.eq(0)) {
        // Reset tracking variables when position is fully closed
        totalInvestmentFromBuyTransactions = new Big(0);
        totalInvestmentFromBuyTransactionsWithCurrencyEffect = new Big(0);
        totalQuantityFromBuyTransactions = new Big(0);
      }

      if (PortfolioCalculatorExtended.ENABLE_LOGGING) {
        console.log(
          'grossPerformanceFromSells',
          grossPerformanceFromSells.toNumber()
        );
        console.log(
          'grossPerformanceFromSellWithCurrencyEffect',
          grossPerformanceFromSellWithCurrencyEffect.toNumber()
        );
      }

      if (activity.type === 'DIVIDEND') {
        const dividend = activity.quantity.mul(activity.unitPrice);

        dividends = dividends.plus(dividend.mul(currentExchangeRate ?? 1));

        dividendsWithCurrencyEffect = dividendsWithCurrencyEffect.plus(
          dividend.mul(exchangeRateAtActivityDate ?? 1)
        );
      }

      const newGrossPerformance = valueOfInvestment
        .minus(totalInvestment)
        .plus(grossPerformanceFromSells)
        .plus(dividends);

      const newGrossPerformanceWithCurrencyEffect =
        valueOfInvestmentWithCurrencyEffect
          .minus(totalInvestmentWithCurrencyEffect)
          .plus(grossPerformanceFromSellsWithCurrencyEffect)
          .plus(dividendsWithCurrencyEffect);

      grossPerformance = newGrossPerformance;

      grossPerformanceWithCurrencyEffect =
        newGrossPerformanceWithCurrencyEffect;

      if (activity.itemType === 'start') {
        dividendsAtStartDateWithCurrencyEffect = dividendsWithCurrencyEffect;
        feesAtStartDate = fees;
        feesAtStartDateWithCurrencyEffect = feesWithCurrencyEffect;
        grossPerformanceAtStartDate = grossPerformance;

        grossPerformanceAtStartDateWithCurrencyEffect =
          grossPerformanceWithCurrencyEffect;
      }

      if (i > indexOfStartActivity) {
        currentValues[activity.date] = valueOfInvestment;

        currentValuesWithCurrencyEffect[activity.date] =
          valueOfInvestmentWithCurrencyEffect;

        dividendValuesWithCurrencyEffect[activity.date] =
          dividendsWithCurrencyEffect.minus(
            dividendsAtStartDateWithCurrencyEffect
          );

        netPerformanceValues[activity.date] = grossPerformance
          .minus(grossPerformanceAtStartDate)
          .minus(fees.minus(feesAtStartDate));

        netPerformanceValuesWithCurrencyEffect[activity.date] =
          grossPerformanceWithCurrencyEffect
            .minus(grossPerformanceAtStartDateWithCurrencyEffect)
            .minus(
              feesWithCurrencyEffect.minus(feesAtStartDateWithCurrencyEffect)
            );

        investmentValuesAccumulated[activity.date] = totalInvestment;

        investmentValuesAccumulatedWithCurrencyEffect[activity.date] =
          totalInvestmentWithCurrencyEffect;

        investmentValuesWithCurrencyEffect[activity.date] = (
          investmentValuesWithCurrencyEffect[activity.date] ?? new Big(0)
        ).add(transactionInvestmentWithCurrencyEffect);
      }

      if (PortfolioCalculatorExtended.ENABLE_LOGGING) {
        console.log('totalInvestment', totalInvestment.toNumber());

        console.log(
          'totalInvestmentWithCurrencyEffect',
          totalInvestmentWithCurrencyEffect.toNumber()
        );

        console.log(
          'totalGrossPerformance',
          grossPerformance.minus(grossPerformanceAtStartDate).toNumber()
        );

        console.log(
          'totalGrossPerformanceWithCurrencyEffect',
          grossPerformanceWithCurrencyEffect
            .minus(grossPerformanceAtStartDateWithCurrencyEffect)
            .toNumber()
        );
      }

      items.push({
        fees,
        feesWithCurrencyEffect,
        grossPerformance,
        grossPerformanceWithCurrencyEffect,
        transactionInvestment,
        transactionInvestmentWithCurrencyEffect,
        date: activity.date,
        investment: totalInvestment,
        investmentBeforeTransaction: totalInvestmentBeforeTransaction,
        investmentBeforeTransactionWithCurrencyEffect:
          totalInvestmentBeforeTransactionWithCurrencyEffect,
        investmentWithCurrencyEffect: totalInvestmentWithCurrencyEffect,
        itemType: activity.itemType,
        quantity: totalQuantity,
        type: activity.type,
        value: valueOfInvestment,
        valueBeforeTransaction: valueOfInvestmentBeforeTransaction,
        valueBeforeTransactionWithCurrencyEffect:
          valueOfInvestmentBeforeTransactionWithCurrencyEffect,
        valueWithCurrencyEffect: valueOfInvestmentWithCurrencyEffect
      });

      if (i === indexOfEndActivity) {
        break;
      }
    }

    return {
      currentValues,
      currentValuesWithCurrencyEffect,
      dividendValuesWithCurrencyEffect,
      initialValue: initialValue!,
      investmentValuesAccumulated,
      investmentValuesAccumulatedWithCurrencyEffect,
      investmentValuesWithCurrencyEffect,
      items,
      netPerformanceValues,
      netPerformanceValuesWithCurrencyEffect
    };
  }

  protected calculatePerformancePercentages({
    accumulatedValuesByDate
  }: {
    accumulatedValuesByDate: { [date: string]: AccumulatedValues };
  }): { [date: string]: PerformancePercentages } {
    return mapValues(accumulatedValuesByDate, (accumulatedValues) => {
      return this.getPerformancePercentagesOfAccumulatedValues({
        accumulatedValues,
        investedCapital: accumulatedValues.totalAverageInvestmentValue,
        investedCapitalWithCurrencyEffect:
          accumulatedValues.totalAverageInvestmentValueWithCurrencyEffect
      });
    });
  }

  protected calculatePerformancePercentagesForDateRange({
    historicalDataItems
  }: {
    historicalDataItems: HistoricalDataItem[];
  }): { [date: string]: PerformancePercentages } {
    const performancePercentagesByDate: {
      [date: string]: PerformancePercentages;
    } = {};

    if (historicalDataItems.length === 0) {
      return performancePercentagesByDate;
    }

    const parsedDates = historicalDataItems.map(({ date }) => {
      return parseDate(date);
    });

    const daysUntilNextItem = parsedDates.slice(1).map((nextDate, index) => {
      const previousDate = parsedDates[index];

      return nextDate && previousDate
        ? differenceInDays(nextDate, previousDate)
        : 0;
    });

    // Take the values at the start date from the first day of the date range
    const [firstHistoricalDataItem] = historicalDataItems;

    const weightedInvestments = this.getWeightedInvestments({
      grossPerformanceAtStartDate: new Big(
        firstHistoricalDataItem.value ?? 0
      ).minus(firstHistoricalDataItem.totalInvestment ?? 0),
      items: historicalDataItems.map(({ totalInvestment }, index) => {
        return {
          daysUntilNextItem: daysUntilNextItem[index],
          investment: new Big(totalInvestment ?? 0)
        };
      })
    });

    const weightedInvestmentsWithCurrencyEffect = this.getWeightedInvestments({
      grossPerformanceAtStartDate: new Big(
        firstHistoricalDataItem.valueWithCurrencyEffect ?? 0
      ).minus(
        firstHistoricalDataItem.totalInvestmentValueWithCurrencyEffect ?? 0
      ),
      items: historicalDataItems.map(
        ({ totalInvestmentValueWithCurrencyEffect }, index) => {
          return {
            daysUntilNextItem: daysUntilNextItem[index],
            investment: new Big(totalInvestmentValueWithCurrencyEffect ?? 0)
          };
        }
      )
    });

    for (const [index, historicalDataItem] of historicalDataItems.entries()) {
      performancePercentagesByDate[historicalDataItem.date] =
        this.getPerformancePercentagesOfHistoricalDataItem({
          historicalDataItem,
          investedCapital: this.getAverageInvestment(
            weightedInvestments[index]
          ).toNumber(),
          investedCapitalWithCurrencyEffect: this.getAverageInvestment(
            weightedInvestmentsWithCurrencyEffect[index]
          ).toNumber()
        });
    }

    return performancePercentagesByDate;
  }

  protected getHoldingPerformance({
    chartDates,
    dataSource,
    daysUntilNextChartDate,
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
      currentValuesWithCurrencyEffect,
      dateRanges,
      daysInMarket,
      indexOfEndActivity,
      indexOfStartActivity,
      investmentValuesAccumulatedWithCurrencyEffect,
      items
    } = valuation;

    const averageInvestmentValues: { [date: string]: Big } = {};

    const averageInvestmentValuesWithCurrencyEffect: {
      [date: string]: Big;
    } = {};

    let investmentAtStartDate: Big | undefined;
    let investmentAtStartDateWithCurrencyEffect: Big | undefined;
    let valueAtStartDate: Big | undefined;
    let valueAtStartDateWithCurrencyEffect: Big | undefined;

    let sumOfWeightedInvestments = new Big(0);
    let sumOfWeightedInvestmentsWithCurrencyEffect = new Big(0);
    let totalInvestmentDays = 0;

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];

      if (!investmentAtStartDate && i >= indexOfStartActivity) {
        investmentAtStartDate = item.investmentBeforeTransaction;

        investmentAtStartDateWithCurrencyEffect =
          item.investmentBeforeTransactionWithCurrencyEffect;

        valueAtStartDate = item.valueBeforeTransaction;

        valueAtStartDateWithCurrencyEffect =
          item.valueBeforeTransactionWithCurrencyEffect;
      }

      if (i > indexOfStartActivity) {
        // Only consider periods with an investment for the calculation of
        // the average investment
        if (
          item.valueBeforeTransaction.gt(0) &&
          ['BUY', 'SELL'].includes(item.type) &&
          investmentAtStartDate &&
          investmentAtStartDateWithCurrencyEffect &&
          valueAtStartDate &&
          valueAtStartDateWithCurrencyEffect
        ) {
          // Calculate the number of days since the previous activity
          const activityDate = new Date(item.date);
          const previousActivityDate = new Date(items[i - 1].date);

          let daysSinceLastActivity = differenceInDays(
            activityDate,
            previousActivityDate
          );
          if (daysSinceLastActivity <= 0) {
            // The time between two activities on the same day is unknown
            // -> Set it to the smallest floating point number greater than 0
            daysSinceLastActivity = Number.EPSILON;
          }

          // Sum up the total investment days since the start date to calculate
          // the average investment
          totalInvestmentDays += daysSinceLastActivity;

          sumOfWeightedInvestments = sumOfWeightedInvestments.add(
            valueAtStartDate
              .minus(investmentAtStartDate)
              .plus(item.investmentBeforeTransaction)
              .mul(daysSinceLastActivity)
          );

          sumOfWeightedInvestmentsWithCurrencyEffect =
            sumOfWeightedInvestmentsWithCurrencyEffect.add(
              valueAtStartDateWithCurrencyEffect
                .minus(investmentAtStartDateWithCurrencyEffect)
                .plus(item.investmentBeforeTransactionWithCurrencyEffect)
                .mul(daysSinceLastActivity)
            );
        }

        // If duration is effectively zero (first day), use the actual investment as the base.
        // Otherwise, use the calculated average investment.
        averageInvestmentValues[item.date] =
          totalInvestmentDays > Number.EPSILON
            ? sumOfWeightedInvestments.div(totalInvestmentDays)
            : item.investment.gt(0)
              ? item.investment
              : new Big(0);

        averageInvestmentValuesWithCurrencyEffect[item.date] =
          totalInvestmentDays > Number.EPSILON
            ? sumOfWeightedInvestmentsWithCurrencyEffect.div(
                totalInvestmentDays
              )
            : item.investmentWithCurrencyEffect.gt(0)
              ? item.investmentWithCurrencyEffect
              : new Big(0);
      }

      if (i === indexOfEndActivity) {
        break;
      }
    }

    const averageInvestmentBetweenStartAndEndDate =
      totalInvestmentDays > 0
        ? sumOfWeightedInvestments.div(totalInvestmentDays)
        : new Big(0);

    const averageInvestmentBetweenStartAndEndDateWithCurrencyEffect =
      totalInvestmentDays > 0
        ? sumOfWeightedInvestmentsWithCurrencyEffect.div(totalInvestmentDays)
        : new Big(0);

    const averageInvestmentByDateRange: { [key: DateRange]: Big } = {};

    for (const {
      dateRange,
      endDateString: rangeEndDateString,
      startDateString: rangeStartDateString
    } of dateRanges) {
      const currentValuesAtDateRangeStartWithCurrencyEffect =
        currentValuesWithCurrencyEffect[rangeStartDateString] ?? new Big(0);

      const investmentValuesAccumulatedAtStartDateWithCurrencyEffect =
        investmentValuesAccumulatedWithCurrencyEffect[rangeStartDateString] ??
        new Big(0);

      const grossPerformanceAtDateRangeStartWithCurrencyEffect =
        currentValuesAtDateRangeStartWithCurrencyEffect.minus(
          investmentValuesAccumulatedAtStartDateWithCurrencyEffect
        );

      const averageInvestmentItems: AverageInvestmentItem[] = [];

      for (
        let i = sortedIndex(chartDates, rangeStartDateString);
        i < chartDates.length;
        i += 1
      ) {
        const date = chartDates[i];

        if (date > rangeEndDateString) {
          break;
        }

        averageInvestmentItems.push({
          daysUntilNextItem: daysUntilNextChartDate[i],
          investment:
            investmentValuesAccumulatedWithCurrencyEffect[date] ?? new Big(0)
        });
      }

      const weightedInvestment = this.getWeightedInvestments({
        grossPerformanceAtStartDate:
          grossPerformanceAtDateRangeStartWithCurrencyEffect,
        items: averageInvestmentItems
      }).at(-1);

      averageInvestmentByDateRange[dateRange] = weightedInvestment
        ? this.getAverageInvestment(weightedInvestment)
        : new Big(0);
    }

    const holdingPerformanceWithAverageInvestment =
      this.getHoldingPerformanceWithInvestedCapital({
        daysInMarket,
        holdingPerformance,
        investedCapital: averageInvestmentBetweenStartAndEndDate,
        investedCapitalByDateRange: averageInvestmentByDateRange,
        investedCapitalValues: averageInvestmentValues,
        investedCapitalValuesWithCurrencyEffect:
          averageInvestmentValuesWithCurrencyEffect,
        investedCapitalWithCurrencyEffect:
          averageInvestmentBetweenStartAndEndDateWithCurrencyEffect
      });

    if (PortfolioCalculatorExtended.ENABLE_LOGGING) {
      const { activities, unitPriceAtEndDate } = valuation;

      const {
        fees: feesAtStartDate,
        feesWithCurrencyEffect: feesAtStartDateWithCurrencyEffect
      } = items[indexOfStartActivity];

      const {
        fees,
        feesWithCurrencyEffect,
        quantity: totalQuantity
      } = items[indexOfEndActivity];

      const {
        grossPerformance,
        grossPerformancePercentage,
        grossPerformancePercentageWithCurrencyEffect,
        grossPerformanceWithCurrencyEffect,
        netPerformance,
        netPerformancePercentage,
        netPerformancePercentageWithCurrencyEffectMap,
        totalDividend,
        totalInvestment,
        totalInvestmentWithCurrencyEffect
      } = holdingPerformanceWithAverageInvestment;

      const feesPerUnit = totalQuantity.gt(0)
        ? fees.minus(feesAtStartDate).div(totalQuantity)
        : new Big(0);

      const feesPerUnitWithCurrencyEffect = totalQuantity.gt(0)
        ? feesWithCurrencyEffect
            .minus(feesAtStartDateWithCurrencyEffect)
            .div(totalQuantity)
        : new Big(0);

      console.log(
        `
        ${symbol}
        Unit price: ${activities[indexOfStartActivity].unitPrice.toFixed(
          2
        )} -> ${unitPriceAtEndDate.toFixed(2)}
        Total investment: ${totalInvestment.toFixed(2)}
        Total investment with currency effect: ${totalInvestmentWithCurrencyEffect.toFixed(
          2
        )}
        Average investment: ${averageInvestmentBetweenStartAndEndDate.toFixed(
          2
        )}
        Average investment with currency effect: ${averageInvestmentBetweenStartAndEndDateWithCurrencyEffect.toFixed(
          2
        )}
        Total dividend: ${totalDividend.toFixed(2)}
        Gross performance: ${grossPerformance.toFixed(
          2
        )} / ${grossPerformancePercentage.mul(100).toFixed(2)}%
        Gross performance with currency effect: ${grossPerformanceWithCurrencyEffect.toFixed(
          2
        )} / ${grossPerformancePercentageWithCurrencyEffect
          .mul(100)
          .toFixed(2)}%
        Fees per unit: ${feesPerUnit.toFixed(2)}
        Fees per unit with currency effect: ${feesPerUnitWithCurrencyEffect.toFixed(
          2
        )}
        Net performance: ${netPerformance.toFixed(
          2
        )} / ${netPerformancePercentage.mul(100).toFixed(2)}%
        Net performance with currency effect: ${netPerformancePercentageWithCurrencyEffectMap[
          'max'
        ].toFixed(2)}%`
      );
    }

    return holdingPerformanceWithAverageInvestment;
  }

  protected getPerformanceCalculationType() {
    return PerformanceCalculationType.ROAI;
  }

  private getAverageInvestment({
    grossPerformanceAtStartDate,
    investment,
    sumOfWeightedInvestments,
    totalInvestmentDays
  }: WeightedInvestment) {
    // The investment of the current item counts for this day only
    if (investment.gt(0)) {
      return sumOfWeightedInvestments
        .add(investment.add(grossPerformanceAtStartDate))
        .div(totalInvestmentDays + 1);
    }

    return totalInvestmentDays > 0
      ? sumOfWeightedInvestments.div(totalInvestmentDays)
      : new Big(0);
  }

  /**
   * Returns the sum of the weighted investments and the number of investment
   * days before each item of a date range. The chart dates are not evenly
   * spaced, and the investment changes on a chart date only. Thus the
   * investment of an item applies to each day until the next item.
   *
   * The gross performance at the start date of the range is added to each
   * investment. Thus the range starts with the value of its first day, and
   * subsequent buy and sell activities stay included.
   */
  private getWeightedInvestments({
    grossPerformanceAtStartDate,
    items
  }: {
    grossPerformanceAtStartDate: Big;
    items: AverageInvestmentItem[];
  }) {
    const weightedInvestments: WeightedInvestment[] = [];

    let sumOfWeightedInvestments = new Big(0);
    let totalInvestmentDays = 0;

    for (const [index, { investment }] of items.entries()) {
      if (index > 0) {
        const previousItem = items[index - 1];

        if (previousItem.investment.gt(0)) {
          sumOfWeightedInvestments = sumOfWeightedInvestments.add(
            previousItem.investment
              .add(grossPerformanceAtStartDate)
              .mul(previousItem.daysUntilNextItem)
          );

          totalInvestmentDays += previousItem.daysUntilNextItem;
        }
      }

      weightedInvestments.push({
        grossPerformanceAtStartDate,
        investment,
        sumOfWeightedInvestments,
        totalInvestmentDays
      });
    }

    return weightedInvestments;
  }
}
