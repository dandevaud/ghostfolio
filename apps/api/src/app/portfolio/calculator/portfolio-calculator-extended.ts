import { CurrentRateService } from '@ghostfolio/api/app/portfolio/current-rate.service';
import { AccumulatedValues } from '@ghostfolio/api/app/portfolio/interfaces/accumulated-values.interface';
import { HoldingPerformance } from '@ghostfolio/api/app/portfolio/interfaces/holding-performance.interface';
import { HoldingValuationItem } from '@ghostfolio/api/app/portfolio/interfaces/holding-valuation-item.interface';
import { HoldingValuation } from '@ghostfolio/api/app/portfolio/interfaces/holding-valuation.interface';
import { PortfolioCalculatorActivityItem } from '@ghostfolio/api/app/portfolio/interfaces/portfolio-calculator-activity-item.interface';
import { PortfolioCalculatorActivity } from '@ghostfolio/api/app/portfolio/interfaces/portfolio-calculator-activity.interface';
import { PortfolioCalculatorHolding } from '@ghostfolio/api/app/portfolio/interfaces/portfolio-calculator-holding.interface';
import { getFactor } from '@ghostfolio/api/helper/portfolio.helper';
import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { PortfolioSnapshotService } from '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { getIntervalFromDateRange } from '@ghostfolio/common/calculation-helper';
import { DATE_RANGES } from '@ghostfolio/common/config';
import { SubscriptionType } from '@ghostfolio/common/enums';
import {
  DATE_FORMAT,
  getAssetProfileIdentifier,
  parseDate,
  resetHours
} from '@ghostfolio/common/helper';
import {
  Activity,
  AssetProfileIdentifier,
  Filter,
  HistoricalDataItem,
  ResponseError
} from '@ghostfolio/common/interfaces';
import { PortfolioSnapshot } from '@ghostfolio/common/models';

import { utc } from '@date-fns/utc';
import { Logger } from '@nestjs/common';
import { AssetSubClass } from '@prisma/client';
import { Big } from 'big.js';
import {
  addDays,
  differenceInDays,
  eachDayOfInterval,
  eachYearOfInterval,
  endOfDay,
  endOfYear,
  format,
  isAfter,
  isBefore,
  isWithinInterval,
  startOfYear,
  subDays
} from 'date-fns';
import { groupBy, sortBy } from 'lodash-es';

import { PortfolioCalculator } from './portfolio-calculator';

export abstract class PortfolioCalculatorExtended extends PortfolioCalculator {
  protected readonly ONE = new Big(1);
  protected readonly ZERO = new Big(0);
  protected activitiesService: ActivitiesService;
  protected marketMap: { [date: string]: { [symbol: string]: Big } } = {};
  private holdings: { [date: string]: { [symbol: string]: Big } } = {};
  private chartDateMap: { [date: string]: true } = {};

  public constructor({
    accountBalanceItems,
    activities,
    configurationService,
    currency,
    currentRateService,
    exchangeRateDataService,
    filters,
    portfolioSnapshotService,
    redisCacheService,
    usePortfolioSnapshotCache = true,
    subscriptionType,
    userId,
    activitiesService
  }: {
    accountBalanceItems: HistoricalDataItem[];
    activities: Activity[];
    configurationService: ConfigurationService;
    currency: string;
    currentRateService: CurrentRateService;
    exchangeRateDataService: ExchangeRateDataService;
    filters: Filter[];
    portfolioSnapshotService: PortfolioSnapshotService;
    redisCacheService: RedisCacheService;
    usePortfolioSnapshotCache?: boolean;
    subscriptionType?: SubscriptionType;
    userId: string;
    activitiesService: ActivitiesService;
  }) {
    super({
      accountBalanceItems,
      activities,
      configurationService,
      currency,
      currentRateService,
      exchangeRateDataService,
      filters,
      portfolioSnapshotService,
      redisCacheService,
      usePortfolioSnapshotCache,
      subscriptionType,
      userId
    });

    this.activitiesService = activitiesService;
  }
  @LogPerformance
  public override async computeSnapshot(): Promise<PortfolioSnapshot> {
    const latestHoldingBalances = this.holdingBalancesByDate.at(-1);

    const holdingBalancesByDate = this.holdingBalancesByDate.filter(
      ({ date }) => {
        const parsedDate = parseDate(date);

        return parsedDate ? isBefore(parsedDate, this.endDate) : false;
      }
    );

    const latestHoldingBalancesInPeriod = holdingBalancesByDate.at(-1);

    if (!latestHoldingBalances || !latestHoldingBalancesInPeriod) {
      return {
        activitiesCount: 0,
        createdAt: new Date(),
        currentValueInBaseCurrency: this.ZERO,
        dividendYieldPercent: this.ZERO,
        dividendYieldPercentWithCurrencyEffect: this.ZERO,
        errors: [],
        hasErrors: false,
        historicalData: [],
        positions: [],
        totalCashInBaseCurrency: this.ZERO,
        totalFeesWithCurrencyEffect: this.ZERO,
        totalInterestWithCurrencyEffect: this.ZERO,
        totalInvestment: this.ZERO,
        totalInvestmentWithCurrencyEffect: this.ZERO,
        totalLiabilitiesWithCurrencyEffect: this.ZERO
      };
    }

    const assetProfileIdentifiersWithQuotes: AssetProfileIdentifier[] = [];
    const cashAssetProfileIdentifiers = new Set<string>();
    const currencies: { [assetProfileIdentifier: string]: string } = {};
    const dataGatheringItems: DataGatheringItem[] = [];
    let totalCashInBaseCurrency = this.ZERO;
    let totalInterestWithCurrencyEffect = this.ZERO;
    let totalLiabilitiesWithCurrencyEffect = this.ZERO;

    for (const {
      assetSubClass,
      currency,
      dataSource,
      quantity,
      symbol
    } of latestHoldingBalancesInPeriod.holdings) {
      // Gather data for all assets except CASH
      if (assetSubClass !== 'CASH') {
        dataGatheringItems.push({
          dataSource,
          symbol
        });

        if (!quantity.eq(0)) {
          assetProfileIdentifiersWithQuotes.push({
            dataSource,
            symbol
          });
        }
      }

      currencies[getAssetProfileIdentifier({ dataSource, symbol })] = currency;
    }

    const exchangeRatesByCurrency =
      await this.exchangeRateDataService.getExchangeRatesByCurrency({
        currencies: Array.from(new Set(Object.values(currencies))),
        endDate: this.endDate,
        startDate: this.startDate,
        targetCurrency: this.currency
      });

    const {
      dataProviderInfos,
      errors: currentRateErrors,
      values: marketSymbols
    } = await this.currentRateService.getValues({
      assetProfileIdentifiersWithQuotes,
      dataGatheringItems,
      dateQuery: {
        gte: this.startDate,
        lt: this.endDate
      },
      subscriptionType: this.subscriptionType
    });

    this.dataProviderInfos = dataProviderInfos;

    const marketSymbolMap: {
      [date: string]: { [assetProfileIdentifier: string]: Big };
    } = {};

    for (const marketSymbol of marketSymbols) {
      const date = format(marketSymbol.date, DATE_FORMAT, { in: utc });

      if (!marketSymbolMap[date]) {
        marketSymbolMap[date] = {};
      }

      if (marketSymbol.marketPrice) {
        marketSymbolMap[date][getAssetProfileIdentifier(marketSymbol)] =
          new Big(marketSymbol.marketPrice);
      }
    }

    const endDateString = format(this.endDate, DATE_FORMAT);

    const daysInMarket = differenceInDays(this.endDate, this.startDate);

    this.chartDateMap = this.getChartDateMap({
      endDate: this.endDate,
      startDate: this.startDate,
      step: Math.round(
        daysInMarket /
          Math.min(
            daysInMarket,
            this.configurationService.get('MAX_CHART_ITEMS')
          )
      )
    });

    for (const accountBalanceItem of this.accountBalanceItems) {
      this.chartDateMap[accountBalanceItem.date] = true;
    }

    const chartDates = sortBy(Object.keys(this.chartDateMap), (chartDate) => {
      return chartDate;
    });

    // The chart dates are the same for each holding and each date range. Thus
    // calculate the number of days until the next chart date one time only.
    const parsedChartDates = chartDates.map((chartDate) => {
      return parseDate(chartDate);
    });

    const daysUntilNextChartDate = parsedChartDates
      .slice(1)
      .map((nextChartDate, index) => {
        const previousChartDate = parsedChartDates[index];

        return nextChartDate && previousChartDate
          ? differenceInDays(nextChartDate, previousChartDate)
          : 0;
      });

    const errors: ResponseError['errors'] = [];
    let hasAnyHoldingPerformanceErrors = false;

    const positions: PortfolioCalculatorHolding[] = [];

    const accumulatedValuesByDate: {
      [date: string]: AccumulatedValues;
    } = {};

    const valuesByAssetProfileIdentifier: {
      [assetProfileIdentifier: string]: {
        averageInvestmentValues: { [date: string]: Big };
        averageInvestmentValuesWithCurrencyEffect: { [date: string]: Big };
        currentValues: { [date: string]: Big };
        currentValuesWithCurrencyEffect: { [date: string]: Big };
        dividendValuesWithCurrencyEffect: { [date: string]: Big };
        investmentValuesAccumulated: { [date: string]: Big };
        investmentValuesAccumulatedWithCurrencyEffect: { [date: string]: Big };
        investmentValuesWithCurrencyEffect: { [date: string]: Big };
        netPerformanceValues: { [date: string]: Big };
        netPerformanceValuesWithCurrencyEffect: { [date: string]: Big };
        netWorthValuesWithCurrencyEffect: { [date: string]: Big };
      };
    } = {};

    for (const item of latestHoldingBalances.holdings) {
      const assetProfileIdentifier = getAssetProfileIdentifier(item);

      const marketPriceInBaseCurrency = (
        marketSymbolMap[endDateString]?.[assetProfileIdentifier] ??
        item.averagePrice
      ).mul(
        exchangeRatesByCurrency[`${item.currency}${this.currency}`]?.[
          endDateString
        ] ?? 1
      );

      const valueInBaseCurrency = marketPriceInBaseCurrency.mul(item.quantity);

      const isCashInBaseCurrency =
        item.assetSubClass === AssetSubClass.CASH &&
        item.currency === this.currency &&
        item.symbol === this.currency;

      const {
        averageInvestment,
        averageInvestmentValues,
        averageInvestmentValuesWithCurrencyEffect,
        averageInvestmentWithCurrencyEffect,
        currentValues,
        currentValuesWithCurrencyEffect,
        dividendValuesWithCurrencyEffect,
        dividendYieldPercent,
        dividendYieldPercentWithCurrencyEffect,
        grossPerformance,
        grossPerformancePercentage,
        grossPerformancePercentageWithCurrencyEffect,
        grossPerformanceWithCurrencyEffect,
        hasErrors,
        investmentValuesAccumulated,
        investmentValuesAccumulatedWithCurrencyEffect,
        investmentValuesWithCurrencyEffect,
        netPerformance,
        netPerformancePercentage,
        netPerformancePercentageWithCurrencyEffectMap,
        netPerformanceValues,
        netPerformanceValuesWithCurrencyEffect,
        netPerformanceWithCurrencyEffectMap,
        totalDividend,
        totalDividendInBaseCurrency,
        totalInterestInBaseCurrency,
        totalInvestment,
        totalInvestmentWithCurrencyEffect,
        totalLiabilitiesInBaseCurrency
      } = this.getHoldingPerformance({
        chartDates,
        daysUntilNextChartDate,
        marketSymbolMap,
        dataSource: item.dataSource,
        end: this.endDate,
        exchangeRates:
          exchangeRatesByCurrency[`${item.currency}${this.currency}`],
        start: this.startDate,
        symbol: item.symbol
      });

      hasAnyHoldingPerformanceErrors =
        hasAnyHoldingPerformanceErrors || hasErrors;

      // Cash in the base currency cannot generate a currency effect and thus
      // contributes nothing but its balance to the performance calculation. It
      // is therefore excluded from the value and the investment, while still
      // contributing to the net worth.
      valuesByAssetProfileIdentifier[assetProfileIdentifier] =
        isCashInBaseCurrency
          ? {
              averageInvestmentValues: {},
              averageInvestmentValuesWithCurrencyEffect: {},
              currentValues: {},
              currentValuesWithCurrencyEffect: {},
              dividendValuesWithCurrencyEffect: {},
              investmentValuesAccumulated: {},
              investmentValuesAccumulatedWithCurrencyEffect: {},
              investmentValuesWithCurrencyEffect: {},
              netPerformanceValues: {},
              netPerformanceValuesWithCurrencyEffect: {},
              netWorthValuesWithCurrencyEffect: currentValuesWithCurrencyEffect
            }
          : {
              averageInvestmentValues,
              averageInvestmentValuesWithCurrencyEffect,
              currentValues,
              currentValuesWithCurrencyEffect,
              dividendValuesWithCurrencyEffect,
              investmentValuesAccumulated,
              investmentValuesAccumulatedWithCurrencyEffect,
              investmentValuesWithCurrencyEffect,
              netPerformanceValues,
              netPerformanceValuesWithCurrencyEffect,
              netWorthValuesWithCurrencyEffect: currentValuesWithCurrencyEffect
            };

      positions.push({
        averageInvestment,
        averageInvestmentWithCurrencyEffect,
        dividendYieldPercent,
        dividendYieldPercentWithCurrencyEffect,
        activitiesCount: item.activitiesCount,
        averagePrice: item.averagePrice,
        currency: item.currency,
        dataSource: item.dataSource,
        dateOfFirstActivity: item.dateOfFirstActivity,
        dividend: totalDividend,
        dividendInBaseCurrency: totalDividendInBaseCurrency,
        fee: item.fee,
        feeInBaseCurrency: item.feeInBaseCurrency,
        grossPerformance: !hasErrors ? (grossPerformance ?? null) : null,
        grossPerformancePercentage: !hasErrors
          ? (grossPerformancePercentage ?? null)
          : null,
        grossPerformancePercentageWithCurrencyEffect: !hasErrors
          ? (grossPerformancePercentageWithCurrencyEffect ?? null)
          : null,
        grossPerformanceWithCurrencyEffect: !hasErrors
          ? (grossPerformanceWithCurrencyEffect ?? null)
          : null,
        includeInHoldings: item.includeInHoldings,
        includeInPerformance: !isCashInBaseCurrency,
        investment: totalInvestment,
        investmentWithCurrencyEffect: totalInvestmentWithCurrencyEffect,
        marketPrice:
          marketSymbolMap[endDateString]?.[
            assetProfileIdentifier
          ]?.toNumber() ?? 1,
        marketPriceInBaseCurrency: marketPriceInBaseCurrency?.toNumber() ?? 1,
        netPerformance: !hasErrors ? (netPerformance ?? null) : null,
        netPerformancePercentage: !hasErrors
          ? (netPerformancePercentage ?? null)
          : null,
        netPerformancePercentageWithCurrencyEffectMap: !hasErrors
          ? (netPerformancePercentageWithCurrencyEffectMap ?? null)
          : null,
        netPerformanceWithCurrencyEffectMap: !hasErrors
          ? (netPerformanceWithCurrencyEffectMap ?? null)
          : null,
        quantity: item.quantity,
        symbol: item.symbol,
        tags: item.tags,
        valueInBaseCurrency
      });

      if (item.assetSubClass === AssetSubClass.CASH) {
        cashAssetProfileIdentifiers.add(assetProfileIdentifier);

        totalCashInBaseCurrency =
          totalCashInBaseCurrency?.plus(valueInBaseCurrency) ?? this.ZERO;
      }

      totalInterestWithCurrencyEffect =
        totalInterestWithCurrencyEffect?.plus(totalInterestInBaseCurrency) ??
        this.ZERO;

      totalLiabilitiesWithCurrencyEffect = totalLiabilitiesWithCurrencyEffect =
        totalLiabilitiesWithCurrencyEffect?.plus(
          totalLiabilitiesInBaseCurrency
        ) ?? this.ZERO;

      if (
        (hasErrors ||
          currentRateErrors?.find(({ dataSource, symbol }) => {
            return dataSource === item.dataSource && symbol === item.symbol;
          })) &&
        item.investment.gt(0) &&
        item.skipErrors === false
      ) {
        errors.push({ dataSource: item.dataSource, symbol: item.symbol });
      }
    }

    const assetProfileIdentifiers = Object.keys(valuesByAssetProfileIdentifier);

    for (const dateString of chartDates) {
      let accumulatedInvestmentValueWithCurrencyEffect = this.ZERO;
      let accumulatedTotalAverageInvestmentValue = this.ZERO;
      let accumulatedTotalAverageInvestmentValueWithCurrencyEffect = this.ZERO;
      let accumulatedTotalCashValueWithCurrencyEffect = this.ZERO;
      let accumulatedTotalCurrentValue = this.ZERO;
      let accumulatedTotalCurrentValueWithCurrencyEffect = this.ZERO;
      let accumulatedTotalDividendValueWithCurrencyEffect = this.ZERO;
      let accumulatedTotalInvestmentValue = this.ZERO;
      let accumulatedTotalInvestmentValueWithCurrencyEffect = this.ZERO;
      let accumulatedTotalNetPerformanceValue = this.ZERO;
      let accumulatedTotalNetPerformanceValueWithCurrencyEffect = this.ZERO;
      let accumulatedTotalNetWorthValueWithCurrencyEffect = this.ZERO;

      for (const assetProfileIdentifier of assetProfileIdentifiers) {
        const assetProfileValues =
          valuesByAssetProfileIdentifier[assetProfileIdentifier];

        const currentValue =
          assetProfileValues.currentValues?.[dateString] ?? this.ZERO;

        const currentValueWithCurrencyEffect =
          assetProfileValues.currentValuesWithCurrencyEffect?.[dateString] ??
          this.ZERO;

        const dividendValueWithCurrencyEffect =
          assetProfileValues.dividendValuesWithCurrencyEffect?.[dateString] ??
          this.ZERO;
        const investmentValueAccumulated =
          assetProfileValues.investmentValuesAccumulated?.[dateString] ??
          this.ZERO;
        const investmentValueAccumulatedWithCurrencyEffect =
          assetProfileValues.investmentValuesAccumulatedWithCurrencyEffect?.[
            dateString
          ] ?? this.ZERO;
        const investmentValueWithCurrencyEffect =
          assetProfileValues.investmentValuesWithCurrencyEffect?.[dateString] ??
          this.ZERO;
        const netPerformanceValue =
          assetProfileValues.netPerformanceValues?.[dateString] ?? this.ZERO;
        const netPerformanceValueWithCurrencyEffect =
          assetProfileValues.netPerformanceValuesWithCurrencyEffect?.[
            dateString
          ] ?? this.ZERO;
        const netWorthValueWithCurrencyEffect =
          assetProfileValues.netWorthValuesWithCurrencyEffect?.[dateString] ??
          this.ZERO;
        const averageInvestmentValue =
          assetProfileValues.averageInvestmentValues?.[dateString] ?? this.ZERO;
        const averageInvestmentValueWithCurrencyEffect =
          assetProfileValues.averageInvestmentValuesWithCurrencyEffect?.[
            dateString
          ] ?? this.ZERO;

        accumulatedInvestmentValueWithCurrencyEffect =
          accumulatedInvestmentValueWithCurrencyEffect.add(
            investmentValueWithCurrencyEffect
          );
        accumulatedTotalAverageInvestmentValue =
          accumulatedTotalAverageInvestmentValue.add(averageInvestmentValue);
        accumulatedTotalAverageInvestmentValueWithCurrencyEffect =
          accumulatedTotalAverageInvestmentValueWithCurrencyEffect.add(
            averageInvestmentValueWithCurrencyEffect
          );

        if (cashAssetProfileIdentifiers.has(assetProfileIdentifier)) {
          accumulatedTotalCashValueWithCurrencyEffect =
            accumulatedTotalCashValueWithCurrencyEffect.add(
              netWorthValueWithCurrencyEffect
            );
        }

        accumulatedTotalCurrentValue =
          accumulatedTotalCurrentValue.add(currentValue);
        accumulatedTotalCurrentValueWithCurrencyEffect =
          accumulatedTotalCurrentValueWithCurrencyEffect.add(
            currentValueWithCurrencyEffect
          );
        accumulatedTotalDividendValueWithCurrencyEffect =
          accumulatedTotalDividendValueWithCurrencyEffect.add(
            dividendValueWithCurrencyEffect
          );
        accumulatedTotalInvestmentValue = accumulatedTotalInvestmentValue.add(
          investmentValueAccumulated
        );
        accumulatedTotalInvestmentValueWithCurrencyEffect =
          accumulatedTotalInvestmentValueWithCurrencyEffect.add(
            investmentValueAccumulatedWithCurrencyEffect
          );
        accumulatedTotalNetPerformanceValue =
          accumulatedTotalNetPerformanceValue.add(netPerformanceValue);
        accumulatedTotalNetPerformanceValueWithCurrencyEffect =
          accumulatedTotalNetPerformanceValueWithCurrencyEffect.add(
            netPerformanceValueWithCurrencyEffect
          );
        accumulatedTotalNetWorthValueWithCurrencyEffect =
          accumulatedTotalNetWorthValueWithCurrencyEffect.add(
            netWorthValueWithCurrencyEffect
          );
      }

      accumulatedValuesByDate[dateString] = {
        investmentValueWithCurrencyEffect:
          accumulatedInvestmentValueWithCurrencyEffect,
        totalAverageInvestmentValue: accumulatedTotalAverageInvestmentValue,
        totalAverageInvestmentValueWithCurrencyEffect:
          accumulatedTotalAverageInvestmentValueWithCurrencyEffect,
        totalCashValueWithCurrencyEffect:
          accumulatedTotalCashValueWithCurrencyEffect,
        totalCurrentValue: accumulatedTotalCurrentValue,
        totalCurrentValueWithCurrencyEffect:
          accumulatedTotalCurrentValueWithCurrencyEffect,
        totalDividendValueWithCurrencyEffect:
          accumulatedTotalDividendValueWithCurrencyEffect,
        totalInvestmentValue: accumulatedTotalInvestmentValue,
        totalInvestmentValueWithCurrencyEffect:
          accumulatedTotalInvestmentValueWithCurrencyEffect,
        totalNetPerformanceValue: accumulatedTotalNetPerformanceValue,
        totalNetPerformanceValueWithCurrencyEffect:
          accumulatedTotalNetPerformanceValueWithCurrencyEffect,
        totalNetWorthValueWithCurrencyEffect:
          accumulatedTotalNetWorthValueWithCurrencyEffect
      };
    }

    const positionsIncludedInHoldings = positions
      .filter(({ includeInHoldings }) => {
        return includeInHoldings;
      })
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      .map(({ includeInHoldings, includeInPerformance, ...rest }) => {
        return rest;
      });

    const historicalData: HistoricalDataItem[] = this.getHistoricalDataItems(
      accumulatedValuesByDate
    );

    const overall = this.calculateOverallPerformance({
      accumulatedValuesByDate,
      positions
    });

    return {
      ...overall,
      errors,
      historicalData,
      totalCashInBaseCurrency,
      totalInterestWithCurrencyEffect,
      totalLiabilitiesWithCurrencyEffect,
      hasErrors: hasAnyHoldingPerformanceErrors || overall.hasErrors,
      positions: positionsIncludedInHoldings
    };
  }

  @LogPerformance
  public async getUnfilteredNetWorth(currency: string): Promise<Big> {
    const activities = await this.activitiesService.getActivities({
      userId: this.userId,
      userCurrency: currency,
      types: ['BUY', 'SELL', 'STAKE'],
      withExcludedAccountsAndActivities: true
    });
    const orders = this.activitiesToPortfolioOrder(activities.activities);
    const activitiesBySymbol = groupBy(orders, ({ assetProfile }) => {
      return assetProfile.symbol;
    });
    const start = orders.reduce(
      (date, order) =>
        (parseDate(date.date)?.getTime() ?? 0) <
        (parseDate(order.date)?.getTime() ?? 0)
          ? date
          : order,
      { date: orders[0].date }
    ).date;

    const startDate = parseDate(start);

    if (!startDate) {
      return this.ZERO;
    }

    const end = new Date(Date.now());

    const datagatheringItems = this.mapToDataGatheringItems(orders);

    const holdings = await this.getHoldings(orders, startDate, end);
    const marketMap = await this.currentRateService.getValues({
      assetProfileIdentifiersWithQuotes: datagatheringItems.map((item) => ({
        dataSource: item.dataSource,
        symbol: item.symbol
      })),
      dataGatheringItems: datagatheringItems,
      dateQuery: { in: [end] }
    });
    const endString = format(end, DATE_FORMAT);

    const exchangeRates = await Promise.all(
      Object.keys(holdings[endString]).map(async (holding) => {
        const symbolCurrency =
          this.getCurrencyFromActivities(activitiesBySymbol, holding) ??
          this.currency;
        const exchangeRate =
          await this.exchangeRateDataService.toCurrencyAtDate(
            1,
            symbolCurrency,
            this.currency,
            end
          );
        return { symbolCurrency, exchangeRate };
      })
    );
    const currencyRates = exchangeRates.reduce<{ [currency: string]: number }>(
      (all, currency): { [currency: string]: number } => {
        all[currency.symbolCurrency] ??= currency.exchangeRate ?? 0;
        return all;
      },
      {}
    );

    return Object.keys(holdings[endString]).reduce((sum, holding) => {
      if (!holdings[endString][holding].toNumber()) {
        return sum;
      }
      const symbol = marketMap.values.find((m) => m.symbol === holding);

      if (symbol?.marketPrice === undefined) {
        Logger.warn(
          `Missing historical market data for ${holding} (${end})`,
          'PortfolioCalculator'
        );
        return sum;
      } else {
        const symbolCurrency = this.getCurrency(holding);
        const price = new Big(currencyRates[symbolCurrency]).mul(
          symbol.marketPrice
        );
        return sum.plus(new Big(price).mul(holdings[endString][holding]));
      }
    }, this.ZERO);
  }

  protected override getActivitiesWithMarketPrices({
    activities,
    assetProfile,
    chartDates,
    endDateString,
    marketSymbolMap,
    startDateString,
    unitPriceAtEndDate,
    unitPriceAtStartDate
  }: {
    activities: PortfolioCalculatorActivityItem[];
    assetProfile: PortfolioCalculatorActivityItem['assetProfile'];
    chartDates: string[];
    endDateString: string;
    marketSymbolMap: {
      [date: string]: { [assetProfileIdentifier: string]: Big };
    };
    startDateString: string;
    unitPriceAtEndDate: Big;
    unitPriceAtStartDate: Big;
  }): PortfolioCalculatorActivityItem[] {
    return super.getActivitiesWithMarketPrices({
      activities,
      assetProfile,
      chartDates,
      endDateString,
      marketSymbolMap,
      startDateString,
      unitPriceAtEndDate,
      unitPriceAtStartDate
    });
  }

  protected override getEmptyHoldingPerformance(): HoldingPerformance {
    return {
      averageInvestment: new Big(0),
      averageInvestmentValues: {},
      averageInvestmentValuesWithCurrencyEffect: {},
      averageInvestmentWithCurrencyEffect: new Big(0),
      currentValues: {},
      currentValuesWithCurrencyEffect: {},
      dividendValuesWithCurrencyEffect: {},
      dividendYieldPercent: new Big(0),
      dividendYieldPercentWithCurrencyEffect: new Big(0),
      grossPerformance: new Big(0),
      grossPerformancePercentage: new Big(0),
      grossPerformancePercentageWithCurrencyEffect: new Big(0),
      grossPerformanceWithCurrencyEffect: new Big(0),
      hasErrors: false,
      investmentValuesAccumulated: {},
      investmentValuesAccumulatedWithCurrencyEffect: {},
      investmentValuesWithCurrencyEffect: {},
      netPerformance: new Big(0),
      netPerformancePercentage: new Big(0),
      netPerformancePercentageWithCurrencyEffectMap: {},
      netPerformanceValues: {},
      netPerformanceValuesWithCurrencyEffect: {},
      netPerformanceWithCurrencyEffectMap: {},
      totalDividend: new Big(0),
      totalDividendInBaseCurrency: new Big(0),
      totalInterestInBaseCurrency: new Big(0),
      totalInvestment: new Big(0),
      totalInvestmentWithCurrencyEffect: new Big(0),
      totalLiabilitiesInBaseCurrency: new Big(0),
      unitPrices: {}
    };
  }

  /**
   * Adds the values which depend on the invested capital of the performance
   * calculation type to the holding performance: the percentages and the
   * dividend yield. The average investment fields keep their names and hold
   * the invested capital of each type.
   */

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
        const startUnitPrice =
          indexOfStartActivity === 0
            ? activities[i + 1]?.unitPrice
            : unitPriceAtStartDate;

        if (startUnitPrice) {
          activity.unitPrice = startUnitPrice;
        }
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
          .mul(activity.unitPriceInBaseCurrency ?? 0)
          .mul(getFactor(activity.type));

        transactionInvestmentWithCurrencyEffect = activity.quantity
          .mul(activity.unitPriceInBaseCurrencyWithCurrencyEffect ?? 0)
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
          totalInvestment = valueOfInvestmentBeforeTransaction;
          totalInvestmentWithCurrencyEffect =
            valueOfInvestmentBeforeTransactionWithCurrencyEffect;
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
          ? (activity.unitPriceInBaseCurrency ?? new Big(0))
              .minus(lastAveragePrice)
              .mul(activity.quantity)
          : new Big(0);

      const grossPerformanceFromSellWithCurrencyEffect =
        activity.type === 'SELL'
          ? (activity.unitPriceInBaseCurrencyWithCurrencyEffect ?? new Big(0))
              .minus(lastAveragePriceWithCurrencyEffect)
              .mul(activity.quantity)
          : new Big(0);

      grossPerformanceFromSells = grossPerformanceFromSells.plus(
        grossPerformanceFromSell
      );

      grossPerformanceFromSellsWithCurrencyEffect =
        grossPerformanceFromSellsWithCurrencyEffect.plus(
          grossPerformanceFromSellWithCurrencyEffect
        );

      lastAveragePrice = totalQuantity.eq(0)
        ? new Big(0)
        : totalInvestment.div(totalQuantity);

      lastAveragePriceWithCurrencyEffect = totalQuantity.eq(0)
        ? new Big(0)
        : totalInvestmentWithCurrencyEffect.div(totalQuantity);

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
      initialValue,
      investmentValuesAccumulated,
      investmentValuesAccumulatedWithCurrencyEffect,
      investmentValuesWithCurrencyEffect,
      items,
      netPerformanceValues,
      netPerformanceValuesWithCurrencyEffect
    };
  }

  @LogPerformance
  public override async getPerformance({
    end,
    start
  }: {
    end: Date;
    start: Date;
  }) {
    await this.snapshotPromise;

    const { historicalData } = this.snapshot;

    const historicalDataItemsOfDateRange: HistoricalDataItem[] = [];

    let dividendInBaseCurrencyAtStartDate: number = 0;
    let netPerformanceAtStartDate: number = 0;
    let netPerformanceWithCurrencyEffectAtStartDate: number = 0;
    let lastTimeWeightedPerformancePercentage: number | undefined;
    let lastTimeWeightedPerformancePercentageWithCurrencyEffect:
      number | undefined;
    let timeWeightedPerformanceInPercentage = 0;
    let timeWeightedPerformanceInPercentageWithCurrencyEffect = 0;

    const endDate = resetHours(end);
    const startDate = resetHours(start);

    for (const historicalDataItem of historicalData) {
      const parsedDate = parseDate(historicalDataItem.date);

      if (!parsedDate) {
        continue;
      }

      const date = resetHours(parsedDate);

      if (!isBefore(date, startDate) && !isAfter(date, endDate)) {
        // Take the values at the start date from the first day of the date
        // range
        if (historicalDataItemsOfDateRange.length === 0) {
          dividendInBaseCurrencyAtStartDate =
            historicalDataItem.dividendInBaseCurrency ?? 0;

          netPerformanceAtStartDate = historicalDataItem.netPerformance ?? 0;

          netPerformanceWithCurrencyEffectAtStartDate =
            historicalDataItem.netPerformanceWithCurrencyEffect ?? 0;
        }

        ({
          timeWeightedPerformanceInPercentage,
          timeWeightedPerformanceInPercentageWithCurrencyEffect,
          lastTimeWeightedPerformancePercentage,
          lastTimeWeightedPerformancePercentageWithCurrencyEffect
        } = this.calculateTimeWeightedPerformance(
          lastTimeWeightedPerformancePercentage,
          historicalDataItem,
          lastTimeWeightedPerformancePercentageWithCurrencyEffect,
          timeWeightedPerformanceInPercentage,
          timeWeightedPerformanceInPercentageWithCurrencyEffect
        ));

        const totalInvestment = historicalDataItem.totalInvestment ?? 0;
        const totalInvestmentValueWithCurrencyEffect =
          historicalDataItem.totalInvestmentValueWithCurrencyEffect ?? 0;
        const netPerformance = historicalDataItem.netPerformance ?? 0;
        const netPerformanceWithCurrencyEffect =
          historicalDataItem.netPerformanceWithCurrencyEffect ?? 0;
        const dividendInBaseCurrency =
          historicalDataItem.dividendInBaseCurrency ?? 0;

        historicalDataItemsOfDateRange.push({
          ...historicalDataItem,
          dividendInBaseCurrency:
            dividendInBaseCurrency - dividendInBaseCurrencyAtStartDate,
          netPerformance: netPerformance - netPerformanceAtStartDate,
          netPerformanceInPercentage:
            totalInvestment > 0
              ? (netPerformance - netPerformanceAtStartDate) / totalInvestment
              : 0,
          netPerformanceWithCurrencyEffect:
            netPerformanceWithCurrencyEffect -
            netPerformanceWithCurrencyEffectAtStartDate,
          netPerformanceInPercentageWithCurrencyEffect:
            totalInvestmentValueWithCurrencyEffect > 0
              ? (netPerformanceWithCurrencyEffect -
                  netPerformanceWithCurrencyEffectAtStartDate) /
                totalInvestmentValueWithCurrencyEffect
              : 0,
          timeWeightedPerformanceInPercentage,
          timeWeightedPerformanceInPercentageWithCurrencyEffect
        });
      }
    }

    const performancePercentagesByDate =
      this.calculatePerformancePercentagesForDateRange({
        historicalDataItems: historicalDataItemsOfDateRange
      });

    const chart = historicalDataItemsOfDateRange.map((historicalDataItem) => {
      return {
        ...historicalDataItem,
        ...performancePercentagesByDate[historicalDataItem.date]
      };
    });

    const lastHistoricalDataItem = historicalDataItemsOfDateRange.at(-1) ?? {
      date: '',
      netPerformance: 0,
      netPerformanceInPercentage: 0,
      netPerformanceWithCurrencyEffect: 0,
      netPerformanceInPercentageWithCurrencyEffect: 0,
      netWorth: 0,
      totalInvestment: 0,
      totalInvestmentValueWithCurrencyEffect: 0,
      valueWithCurrencyEffect: 0
    };

    return {
      chart,
      netPerformance: lastHistoricalDataItem.netPerformance,
      netPerformanceInPercentage:
        lastHistoricalDataItem.netPerformanceInPercentage,
      netPerformanceWithCurrencyEffect:
        lastHistoricalDataItem.netPerformanceWithCurrencyEffect,
      netPerformanceInPercentageWithCurrencyEffect:
        lastHistoricalDataItem.netPerformanceInPercentageWithCurrencyEffect,
      netWorth: lastHistoricalDataItem.netWorth,
      totalInvestment: lastHistoricalDataItem.totalInvestment,
      totalInvestmentValueWithCurrencyEffect:
        lastHistoricalDataItem.totalInvestmentValueWithCurrencyEffect,
      valueWithCurrencyEffect: lastHistoricalDataItem.valueWithCurrencyEffect
    };
  }

  protected getHistoricalDataItems(accumulatedValuesByDate: {
    [dateString: string]: AccumulatedValues;
  }): HistoricalDataItem[] {
    const performancePercentagesByDate = this.calculatePerformancePercentages({
      accumulatedValuesByDate
    });

    return Object.entries(accumulatedValuesByDate).map(([date, values]) => {
      const {
        investmentValueWithCurrencyEffect,
        totalCashValueWithCurrencyEffect,
        totalCurrentValue,
        totalCurrentValueWithCurrencyEffect,
        totalDividendValueWithCurrencyEffect,
        totalInvestmentValue,
        totalInvestmentValueWithCurrencyEffect,
        totalNetPerformanceValue,
        totalNetPerformanceValueWithCurrencyEffect,
        totalNetWorthValueWithCurrencyEffect
      } = values;
      return {
        ...performancePercentagesByDate[date],
        date,
        dividendInBaseCurrency: totalDividendValueWithCurrencyEffect.toNumber(),
        investmentValueWithCurrencyEffect:
          investmentValueWithCurrencyEffect.toNumber(),
        netPerformance: totalNetPerformanceValue.toNumber(),
        netPerformanceWithCurrencyEffect:
          totalNetPerformanceValueWithCurrencyEffect.toNumber(),
        netWorth: totalNetWorthValueWithCurrencyEffect.toNumber(),
        totalCashInBaseCurrency: totalCashValueWithCurrencyEffect.toNumber(),
        totalInvestment: totalInvestmentValue.toNumber(),
        totalInvestmentValueWithCurrencyEffect:
          totalInvestmentValueWithCurrencyEffect.toNumber(),
        value: totalCurrentValue.toNumber(),
        valueWithCurrencyEffect: totalCurrentValueWithCurrencyEffect.toNumber()
      };
    });
  }

  @LogPerformance
  protected activitiesToPortfolioOrder(
    activities: Activity[]
  ): PortfolioCalculatorActivity[] {
    return activities
      .map(
        ({
          date,
          fee,
          quantity,
          assetProfile,
          tags = [],
          type,
          feeInBaseCurrency,
          unitPrice
        }) => {
          if (isAfter(date, new Date(Date.now()))) {
            // Adapt date to today if activity is in future (e.g. liability)
            // to include it in the interval
            date = endOfDay(new Date(Date.now()));
          }

          return {
            assetProfile,
            tags,
            type,
            date: format(date, DATE_FORMAT),
            fee: new Big(fee),
            quantity: new Big(quantity),
            unitPrice: new Big(unitPrice),
            feeInBaseCurrency: new Big(feeInBaseCurrency)
          };
        }
      )
      .sort((a, b) => {
        return a.date?.localeCompare(b.date);
      });
  }

  @LogPerformance
  protected async getHoldings(
    activities: PortfolioCalculatorActivity[],
    start: Date,
    end: Date
  ) {
    if (
      this.holdings &&
      Object.keys(this.holdings).some((h) => {
        const parsedDate = parseDate(h);

        return parsedDate ? isAfter(parsedDate, subDays(end, 1)) : false;
      }) &&
      Object.keys(this.holdings).some((h) => {
        const parsedDate = parseDate(h);

        return parsedDate ? isBefore(parsedDate, addDays(start, 1)) : false;
      })
    ) {
      return this.holdings;
    }

    await this.computeHoldings(activities, start, end);
    return this.holdings;
  }

  @LogPerformance
  protected async computeHoldings(
    activities: PortfolioCalculatorActivity[],
    start: Date,
    end: Date
  ) {
    const investmentByDate = this.getInvestmentByDate(activities);
    this.calculateHoldings(investmentByDate, start, end);
  }

  @LogPerformance
  protected calculateInitialHoldings(
    investmentByDate: { [date: string]: PortfolioCalculatorActivity[] },
    start: Date,
    currentHoldings: { [date: string]: { [symbol: string]: Big } }
  ) {
    const preRangeTrades = Object.keys(investmentByDate)
      .filter((date) => resetHours(new Date(date)) <= start)
      .map((date) => investmentByDate[date])
      .reduce((a, b) => a.concat(b), [])
      .reduce((groupBySymbol, trade) => {
        if (!groupBySymbol[trade.assetProfile.symbol]) {
          groupBySymbol[trade.assetProfile.symbol] = [];
        }

        groupBySymbol[trade.assetProfile.symbol].push(trade);

        return groupBySymbol;
      }, {});

    currentHoldings[format(start, DATE_FORMAT)] = {};

    for (const symbol of Object.keys(preRangeTrades)) {
      const trades: PortfolioCalculatorActivity[] = preRangeTrades[symbol];
      const startQuantity = trades.reduce((sum, trade) => {
        return sum.plus(trade.quantity.mul(getFactor(trade.type)));
      }, this.ZERO);
      currentHoldings[format(start, DATE_FORMAT)][symbol] = startQuantity;
    }
  }

  @LogPerformance
  protected getInvestmentByDate(activities: PortfolioCalculatorActivity[]): {
    [date: string]: PortfolioCalculatorActivity[];
  } {
    return activities.reduce((groupedByDate, order) => {
      if (!groupedByDate[order.date]) {
        groupedByDate[order.date] = [];
      }

      groupedByDate[order.date].push(order);

      return groupedByDate;
    }, {});
  }

  @LogPerformance
  protected mapToDataGatheringItems(
    orders: PortfolioCalculatorActivity[]
  ): DataGatheringItem[] {
    return orders
      .map((activity) => {
        return {
          symbol: activity.assetProfile.symbol,
          dataSource: activity.assetProfile.dataSource
        };
      })
      .filter(
        (gathering, i, arr) =>
          arr.findIndex((t) => t.symbol === gathering.symbol) === i
      );
  }

  protected getCurrency(symbol: string): string {
    return (
      this.getCurrencyFromActivities(this.activities, symbol) ?? this.currency
    );
  }

  protected getCurrencyFromActivities(
    activitiesBySymbol:
      | PortfolioCalculatorActivity[]
      | { [symbol: string]: PortfolioCalculatorActivity[] },
    symbol: string
  ): string | undefined {
    if (Array.isArray(activitiesBySymbol)) {
      return activitiesBySymbol.find((a) => a.assetProfile.symbol === symbol)
        ?.assetProfile.currency;
    } else {
      return activitiesBySymbol[symbol]?.[0]?.assetProfile.currency;
    }
  }
  public getTransactionPoints() {
    return this.holdingBalancesByDate;
  }

  @LogPerformance
  private calculateHoldings(
    investmentByDate: { [date: string]: PortfolioCalculatorActivity[] },
    start: Date,
    end: Date
  ) {
    const transactionDates = new Set(Object.keys(investmentByDate));
    const dates = eachDayOfInterval({ start, end }, { step: 1 }).map((date) => {
      return resetHours(date);
    });
    const currentHoldings: { [date: string]: { [symbol: string]: Big } } = {};

    this.calculateInitialHoldings(investmentByDate, start, currentHoldings);

    for (let i = 1; i < dates.length; i++) {
      const dateString = format(dates[i], DATE_FORMAT);
      const previousDateString = format(dates[i - 1], DATE_FORMAT);
      if (transactionDates.has(dateString)) {
        const holdings = { ...currentHoldings[previousDateString] };
        investmentByDate[dateString].forEach((trade) => {
          holdings[trade.assetProfile.symbol] ??= this.ZERO;
          holdings[trade.assetProfile.symbol] = holdings[
            trade.assetProfile.symbol
          ].plus(trade.quantity.mul(getFactor(trade.type)));
        });
        currentHoldings[dateString] = holdings;
      } else {
        currentHoldings[dateString] = currentHoldings[previousDateString];
      }
    }

    this.holdings = currentHoldings;
  }

  @LogPerformance
  protected override getChartDateMap({
    endDate,
    startDate,
    step
  }: {
    endDate: Date;
    startDate: Date;
    step: number;
  }): { [date: string]: true } {
    // Create a map of all relevant chart dates:
    // 1. Add transaction point dates
    this.chartDateMap = this.holdingBalancesByDate.reduce<{
      [date: string]: true;
    }>((result, { date }) => {
      result[date] = true;
      return result;
    }, {});

    // 2. Add dates between transactions respecting the specified step size
    for (const date of eachDayOfInterval(
      { end: endDate, start: startDate },
      { step }
    )) {
      this.chartDateMap[format(date, DATE_FORMAT)] = true;
    }

    if (step > 1) {
      // Reduce the step size of last 90 days
      for (const date of eachDayOfInterval(
        { end: endDate, start: subDays(endDate, 90) },
        { step: 3 }
      )) {
        this.chartDateMap[format(date, DATE_FORMAT)] = true;
      }

      // Reduce the step size of last 30 days
      for (const date of eachDayOfInterval(
        { end: endDate, start: subDays(endDate, 30) },
        { step: 1 }
      )) {
        this.chartDateMap[format(date, DATE_FORMAT)] = true;
      }
    }

    // Make sure the end date is present
    this.chartDateMap[format(endDate, DATE_FORMAT)] = true;

    // Make sure some key dates are present
    for (const dateRange of DATE_RANGES) {
      const { endDate: dateRangeEnd, startDate: dateRangeStart } =
        getIntervalFromDateRange({ dateRange, startDate });

      if (
        !isBefore(dateRangeStart, startDate) &&
        !isAfter(dateRangeStart, endDate)
      ) {
        this.chartDateMap[format(dateRangeStart, DATE_FORMAT)] = true;
      }

      if (
        !isBefore(dateRangeEnd, startDate) &&
        !isAfter(dateRangeEnd, endDate)
      ) {
        this.chartDateMap[format(dateRangeEnd, DATE_FORMAT)] = true;
      }
    }

    // Make sure the first and last date of each calendar year is present
    const interval = { start: this.startDate, end: this.endDate };

    for (const date of eachYearOfInterval(interval)) {
      const yearStart = startOfYear(date);
      const yearEnd = endOfYear(date);

      if (isWithinInterval(yearStart, interval)) {
        // Add start of year (YYYY-01-01)
        this.chartDateMap[format(yearStart, DATE_FORMAT)] = true;
      }

      if (isWithinInterval(yearEnd, interval)) {
        // Add end of year (YYYY-12-31)
        this.chartDateMap[format(yearEnd, DATE_FORMAT)] = true;
      }
    }

    return this.chartDateMap;
  }

  private calculateTimeWeightedPerformance(
    lastTimeWeightedPerformancePercentage: number | undefined,
    historicalDataItem: HistoricalDataItem,
    lastTimeWeightedPerformancePercentageWithCurrencyEffect: number | undefined,
    timeWeightedPerformanceInPercentage: number,
    timeWeightedPerformanceInPercentageWithCurrencyEffect: number
  ): {
    timeWeightedPerformanceInPercentage: number;
    timeWeightedPerformanceInPercentageWithCurrencyEffect: number;
    lastTimeWeightedPerformancePercentage: number | undefined;
    lastTimeWeightedPerformancePercentageWithCurrencyEffect: number | undefined;
  } {
    timeWeightedPerformanceInPercentage =
      lastTimeWeightedPerformancePercentage !== undefined
        ? (1 + timeWeightedPerformanceInPercentage) *
            ((1 +
              (historicalDataItem.timeWeightedPerformanceInPercentage ?? 0)) /
              (1 + lastTimeWeightedPerformancePercentage)) -
          1
        : 0;
    timeWeightedPerformanceInPercentageWithCurrencyEffect =
      lastTimeWeightedPerformancePercentageWithCurrencyEffect !== undefined
        ? (1 + timeWeightedPerformanceInPercentageWithCurrencyEffect) *
            ((1 +
              (historicalDataItem.timeWeightedPerformanceInPercentageWithCurrencyEffect ??
                0)) /
              (1 + lastTimeWeightedPerformancePercentageWithCurrencyEffect)) -
          1
        : 0;
    return {
      timeWeightedPerformanceInPercentage,
      timeWeightedPerformanceInPercentageWithCurrencyEffect,
      lastTimeWeightedPerformancePercentage:
        historicalDataItem.timeWeightedPerformanceInPercentage,
      lastTimeWeightedPerformancePercentageWithCurrencyEffect:
        historicalDataItem.timeWeightedPerformanceInPercentageWithCurrencyEffect
    };
  }
}
