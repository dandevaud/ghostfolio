import {
  activityDummyData,
  loadExportFile,
  assetProfileDummyData,
  userDummyData
} from '@ghostfolio/api/app/portfolio/calculator/portfolio-calculator-test-utils';
import { PortfolioCalculatorFactory } from '@ghostfolio/api/app/portfolio/calculator/portfolio-calculator.factory';
import { CurrentRateService } from '@ghostfolio/api/app/portfolio/current-rate.service';
import { CurrentRateServiceMock } from '@ghostfolio/api/app/portfolio/current-rate.service.mock';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { ExchangeRateDataServiceMock } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service.mock';
import { PortfolioSnapshotService } from '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service';
import { PortfolioSnapshotServiceMock } from '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service.mock';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { RedisCacheServiceMock } from '@ghostfolio/api/services/redis-cache/redis-cache.service.mock';
import { getIntervalFromDateRange } from '@ghostfolio/common/calculation-helper';
import { parseDate } from '@ghostfolio/common/helper';
import { Activity, ExportResponse } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Big } from 'big.js';
import { differenceInDays } from 'date-fns';
import { join } from 'path';

jest.mock('@ghostfolio/api/app/portfolio/current-rate.service', () => {
  return {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    CurrentRateService: jest.fn().mockImplementation(() => {
      return CurrentRateServiceMock;
    })
  };
});

jest.mock(
  '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service',
  () => {
    return {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      PortfolioSnapshotService: jest.fn().mockImplementation(() => {
        return PortfolioSnapshotServiceMock;
      })
    };
  }
);

jest.mock('@ghostfolio/api/services/redis-cache/redis-cache.service', () => {
  return {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    RedisCacheService: jest.fn().mockImplementation(() => {
      return RedisCacheServiceMock;
    })
  };
});

jest.mock(
  '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service',
  () => {
    return {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      ExchangeRateDataService: jest.fn().mockImplementation(() => {
        return ExchangeRateDataServiceMock;
      })
    };
  }
);

describe('PortfolioCalculator', () => {
  let exportResponse: ExportResponse;

  let configurationService: ConfigurationService;
  let currentRateService: CurrentRateService;
  let exchangeRateDataService: ExchangeRateDataService;
  let portfolioCalculatorFactory: PortfolioCalculatorFactory;
  let portfolioSnapshotService: PortfolioSnapshotService;
  let redisCacheService: RedisCacheService;
  let activitiesService: ActivitiesService;

  beforeAll(() => {
    exportResponse = loadExportFile(
      join(
        __dirname,
        '../../../../../../../test/import/ok/novn-buy-and-sell-partially.json'
      )
    );
  });

  beforeEach(() => {
    configurationService = new ConfigurationService();

    currentRateService = new CurrentRateService(null, null, null);

    exchangeRateDataService = new ExchangeRateDataService(
      null,
      null,
      null,
      null
    );

    portfolioSnapshotService = new PortfolioSnapshotService(null, null);

    redisCacheService = new RedisCacheService(null, null);

    activitiesService = new ActivitiesService(
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null
    );

    portfolioCalculatorFactory = new PortfolioCalculatorFactory(
      configurationService,
      currentRateService,
      exchangeRateDataService,
      portfolioSnapshotService,
      redisCacheService,
      activitiesService
    );
  });

  describe('get current positions', () => {
    it('with NOVN.SW buy and sell partially', async () => {
      jest.useFakeTimers().setSystemTime(parseDate('2022-04-11').getTime());

      const activities: Activity[] = exportResponse.activities.map(
        (activity) => ({
          ...activityDummyData,
          ...activity,
          date: parseDate(activity.date),
          feeInAssetProfileCurrency: activity.fee,
          feeInBaseCurrency: activity.fee,
          assetProfile: {
            ...assetProfileDummyData,
            currency: activity.currency,
            dataSource: activity.dataSource,
            name: 'Novartis AG',
            symbol: activity.symbol
          },
          unitPriceInAssetProfileCurrency: activity.unitPrice
        })
      );

      const portfolioCalculator = portfolioCalculatorFactory.createCalculator({
        activities,
        calculationType: PerformanceCalculationType.MWRTWR,
        currency: 'CHF',
        usePortfolioSnapshotCache: false,
        userId: userDummyData.id
      });

      const portfolioSnapshot = await portfolioCalculator.computeSnapshot();

      const investments = portfolioCalculator.getInvestments();

      const investmentsByMonth = portfolioCalculator.getInvestmentsByGroup({
        data: portfolioSnapshot.historicalData,
        groupBy: 'month'
      });

      expect(portfolioSnapshot).toMatchObject({
        currentValueInBaseCurrency: new Big('87.8'),
        errors: [],
        hasErrors: false,
        positions: [
          {
            averagePrice: new Big('75.80'),
            currency: 'CHF',
            dataSource: 'YAHOO',
            dividend: new Big('0'),
            dividendInBaseCurrency: new Big('0'),
            fee: new Big('4.25'),
            feeInBaseCurrency: new Big('4.25'),
            grossPerformance: new Big('21.93'),
            grossPerformancePercentage: new Big('0.14465699208443271768'),
            grossPerformancePercentageWithCurrencyEffect: new Big(
              '0.14465699208443271768'
            ),
            grossPerformanceWithCurrencyEffect: new Big('21.93'),
            investment: new Big('75.8'),
            investmentWithCurrencyEffect: new Big('75.8'),
            netPerformance: new Big('17.68'),
            netPerformancePercentage: new Big('0.11971720817313392'),
            netPerformancePercentageWithCurrencyEffectMap: {
              max: new Big('0.11971720817313392')
            },
            netPerformanceWithCurrencyEffectMap: { max: new Big('17.68') },
            marketPrice: 87.8,
            marketPriceInBaseCurrency: 87.8,
            quantity: new Big('1'),
            symbol: 'NOVN.SW',
            tags: [],
            valueInBaseCurrency: new Big('87.8')
          }
        ],
        totalFeesWithCurrencyEffect: new Big('4.25'),
        totalInterestWithCurrencyEffect: new Big('0'),
        totalInvestment: new Big('75.8'),
        totalInvestmentWithCurrencyEffect: new Big('75.8'),
        totalLiabilitiesWithCurrencyEffect: new Big('0')
      });

      expect(portfolioSnapshot.historicalData.at(-1)).toMatchObject(
        expect.objectContaining({
          netPerformance: 17.68,
          netPerformanceInPercentage: 0.11662269129287598945,
          netPerformanceInPercentageWithCurrencyEffect: 0.11662269129287598945,
          netPerformanceWithCurrencyEffect: 17.68,
          totalInvestmentValueWithCurrencyEffect: 75.8
        })
      );

      expect(investments).toEqual([
        { date: '2022-03-07', investment: new Big('151.6') },
        { date: '2022-04-08', investment: new Big('75.8') }
      ]);

      expect(investmentsByMonth).toEqual([
        { date: '2022-03-01', investment: 151.6 },
        { date: '2022-04-01', investment: -75.8 }
      ]);

      const { endDate, startDate } = getIntervalFromDateRange({
        dateRange: 'max'
      });

      const performance = await portfolioCalculator.getPerformance({
        end: endDate,
        start: startDate
      });

      const periodReturn =
        performance.netPerformanceInPercentageWithCurrencyEffect;

      expect(performance.netPerformanceInPercentage).toEqual(periodReturn);

      expect(periodReturn).not.toEqual(0.11662269129287598945);

      const cashFlows: { amount: number; date: Date }[] = [
        { amount: -(2 * 75.8 + 2.95), date: parseDate('2022-03-07') },
        { amount: 85.73 - 1.3, date: parseDate('2022-04-08') },
        { amount: 87.8, date: parseDate('2022-04-11') }
      ];

      const days = differenceInDays(cashFlows.at(-1)!.date, cashFlows[0].date);

      const netPresentValue = cashFlows.reduce((sum, { amount, date }) => {
        const exponent = differenceInDays(date, cashFlows[0].date) / days;

        return sum + amount / Math.pow(1 + periodReturn, exponent);
      }, 0);

      expect(netPresentValue).toBeCloseTo(0, 8);

      expect(performance.chart.at(-1)).toHaveProperty(
        'timeWeightedPerformanceInPercentageWithCurrencyEffect'
      );

      const performanceOfDateRange = await portfolioCalculator.getPerformance({
        end: endDate,
        start: parseDate('2022-04-01')
      });

      const firstChartItemOfDateRange = performanceOfDateRange.chart[0];
      const lastChartItemOfDateRange = performanceOfDateRange.chart.at(-1)!;

      const periodReturnOfDateRange =
        performanceOfDateRange.netPerformanceInPercentageWithCurrencyEffect;

      const cashFlowsOfDateRange: { amount: number; date: Date }[] = [
        {
          amount: -firstChartItemOfDateRange.valueWithCurrencyEffect!,
          date: parseDate(firstChartItemOfDateRange.date)
        },
        { amount: 85.73 - 1.3, date: parseDate('2022-04-08') },
        {
          amount: lastChartItemOfDateRange.valueWithCurrencyEffect!,
          date: parseDate(lastChartItemOfDateRange.date)
        }
      ];

      const daysOfDateRange = differenceInDays(
        cashFlowsOfDateRange.at(-1)!.date,
        cashFlowsOfDateRange[0].date
      );

      const netPresentValueOfDateRange = cashFlowsOfDateRange.reduce(
        (sum, { amount, date }) => {
          const exponent =
            differenceInDays(date, cashFlowsOfDateRange[0].date) /
            daysOfDateRange;

          return sum + amount / Math.pow(1 + periodReturnOfDateRange, exponent);
        },
        0
      );

      expect(netPresentValueOfDateRange).toBeCloseTo(0, 8);

      expect(periodReturnOfDateRange).not.toEqual(periodReturn);
    });
  });
});
