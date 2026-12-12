import {
  activityDummyData,
  assetProfileDummyData,
  loadActivitiesFromExportFile,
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
import { Activity } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { differenceInDays } from 'date-fns';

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
  let portfolioCalculatorFactory: PortfolioCalculatorFactory;

  beforeEach(() => {
    PortfolioSnapshotServiceMock.reset();
    RedisCacheServiceMock.reset();

    portfolioCalculatorFactory = new PortfolioCalculatorFactory(
      new ConfigurationService(),
      new CurrentRateService(null, null, null),
      new ExchangeRateDataService(null, null, null, null),
      new PortfolioSnapshotService(null, null),
      new RedisCacheService(null, null),
      new ActivitiesService(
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
      )
    );
  });

  describe('get performance', () => {
    it('with NOVN.SW buy and sell partially', async () => {
      jest.useFakeTimers().setSystemTime(parseDate('2022-04-11').getTime());

      const { activities, userCurrency } = loadActivitiesFromExportFile(
        'novn-buy-and-sell-partially.json'
      );

      const createCalculator = (
        calculationType: PerformanceCalculationType
      ) => {
        return portfolioCalculatorFactory.createCalculator({
          activities,
          calculationType,
          currency: userCurrency,
          usePortfolioSnapshotCache: false,
          userId: userDummyData.id
        });
      };

      const xirrPortfolioCalculator = createCalculator(
        PerformanceCalculationType.XIRR
      );
      const roitwrPortfolioCalculator = createCalculator(
        PerformanceCalculationType.ROITWR
      );

      await xirrPortfolioCalculator.computeSnapshot();
      await roitwrPortfolioCalculator.computeSnapshot();

      const { endDate, startDate } = getIntervalFromDateRange({
        dateRange: 'max'
      });

      const xirrPerformance = await xirrPortfolioCalculator.getPerformance({
        end: endDate,
        start: startDate
      });

      const roitwrPerformance = await roitwrPortfolioCalculator.getPerformance({
        end: endDate,
        start: startDate
      });

      const periodReturn =
        xirrPerformance.netPerformanceInPercentageWithCurrencyEffect;

      expect(xirrPerformance.chart).toEqual(roitwrPerformance.chart);

      expect(xirrPerformance.chart.at(-1)).toHaveProperty(
        'timeWeightedPerformanceInPercentageWithCurrencyEffect'
      );

      expect(periodReturn).toEqual(xirrPerformance.netPerformanceInPercentage);

      const cashFlows: { amount: number; date: Date }[] = [
        { amount: -(2 * 75.8 + 2.95), date: parseDate('2022-03-07') },
        { amount: 85.73 - 1.3, date: parseDate('2022-04-08') },
        { amount: 87.8, date: parseDate('2022-04-11') }
      ];

      const firstDate = cashFlows[0].date;

      const days = differenceInDays(cashFlows.at(-1).date, cashFlows[0].date);

      const annualizedReturn = Math.pow(1 + periodReturn, 365 / days) - 1;

      const netPresentValue = cashFlows.reduce((sum, { amount, date }) => {
        const years = differenceInDays(date, firstDate) / 365;

        return sum + amount / Math.pow(1 + annualizedReturn, years);
      }, 0);

      expect(netPresentValue).toBeCloseTo(0, 8);

      expect(periodReturn).toBeGreaterThan(0);
      expect(periodReturn).toBeLessThan(1);

      const performanceOfDateRange =
        await xirrPortfolioCalculator.getPerformance({
          end: endDate,
          start: parseDate('2022-04-01')
        });

      const firstChartItemOfDateRange = performanceOfDateRange.chart[0];
      const lastChartItemOfDateRange = performanceOfDateRange.chart.at(-1);

      expect(firstChartItemOfDateRange.date).toBe('2022-04-01');

      const periodReturnOfDateRange =
        performanceOfDateRange.netPerformanceInPercentageWithCurrencyEffect;

      const daysOfDateRange = differenceInDays(
        parseDate(lastChartItemOfDateRange.date),
        parseDate(firstChartItemOfDateRange.date)
      );

      const annualizedReturnOfDateRange =
        Math.pow(1 + periodReturnOfDateRange, 365 / daysOfDateRange) - 1;

      const cashFlowsOfDateRange: { amount: number; date: Date }[] = [
        {
          amount: -firstChartItemOfDateRange.valueWithCurrencyEffect,
          date: parseDate(firstChartItemOfDateRange.date)
        },
        { amount: 85.73 - 1.3, date: parseDate('2022-04-08') },
        {
          amount: lastChartItemOfDateRange.valueWithCurrencyEffect,
          date: parseDate(lastChartItemOfDateRange.date)
        }
      ];

      const netPresentValueOfDateRange = cashFlowsOfDateRange.reduce(
        (sum, { amount, date }) => {
          const years =
            differenceInDays(date, cashFlowsOfDateRange[0].date) / 365;

          return (
            sum + amount / Math.pow(1 + annualizedReturnOfDateRange, years)
          );
        },
        0
      );

      expect(netPresentValueOfDateRange).toBeCloseTo(0, 8);

      expect(periodReturnOfDateRange).toBeGreaterThan(0);

      const { positions } = await xirrPortfolioCalculator.getSnapshot();

      const holding = positions.find(({ dataSource, symbol }) => {
        return dataSource === 'YAHOO' && symbol === 'NOVN.SW';
      });

      expect(holding).toBeDefined();

      const holdingPeriodReturn =
        holding.netPerformancePercentageWithCurrencyEffectMap['max'].toNumber();

      expect(holding.netPerformancePercentage.toNumber()).toEqual(
        holdingPeriodReturn
      );

      expect(holdingPeriodReturn).toBeCloseTo(periodReturn, 8);

      expect(holdingPeriodReturn).toBeGreaterThan(0);
      expect(holdingPeriodReturn).toBeLessThan(1);

      const holdingCashFlows: { amount: number; date: Date }[] = [
        { amount: -(2 * 75.8 + 2.95), date: parseDate('2022-03-07') },
        { amount: 85.73 - 1.3, date: parseDate('2022-04-08') },
        { amount: 87.8, date: parseDate('2022-04-11') }
      ];

      const holdingAnnualizedReturn =
        Math.pow(1 + holdingPeriodReturn, 365 / days) - 1;

      const holdingNetPresentValue = holdingCashFlows.reduce(
        (sum, { amount, date }) => {
          const years = differenceInDays(date, holdingCashFlows[0].date) / 365;

          return sum + amount / Math.pow(1 + holdingAnnualizedReturn, years);
        },
        0
      );

      expect(holdingNetPresentValue).toBeCloseTo(0, 8);
    });

    it('uses the holding period of a holding which starts later than the portfolio', async () => {
      jest.useFakeTimers().setSystemTime(parseDate('2023-07-10').getTime());

      const createActivity = ({
        date,
        quantity,
        symbol,
        type,
        unitPrice
      }: {
        date: string;
        quantity: number;
        symbol: string;
        type: 'BUY' | 'SELL';
        unitPrice: number;
      }): Activity => {
        return {
          ...activityDummyData,
          assetProfile: {
            ...assetProfileDummyData,
            currency: 'CHF',
            dataSource: 'YAHOO',
            name: symbol,
            symbol
          },
          currency: 'CHF',
          date: parseDate(date),
          fee: 0,
          feeInAssetProfileCurrency: 0,
          feeInBaseCurrency: 0,
          quantity,
          tags: [],
          type,
          unitPrice,
          unitPriceInAssetProfileCurrency: unitPrice
        };
      };

      const activities: Activity[] = [
        createActivity({
          date: '2021-09-16',
          quantity: 1,
          symbol: 'MSFT',
          type: 'BUY',
          unitPrice: 89.12
        }),
        createActivity({
          date: '2023-01-03',
          quantity: 1,
          symbol: 'GOOGL',
          type: 'BUY',
          unitPrice: 89.12
        })
      ];

      const portfolioCalculator = portfolioCalculatorFactory.createCalculator({
        activities,
        calculationType: PerformanceCalculationType.XIRR,
        currency: 'CHF',
        usePortfolioSnapshotCache: false,
        userId: userDummyData.id
      });

      await portfolioCalculator.computeSnapshot();

      const { positions } = await portfolioCalculator.getSnapshot();

      const msft = positions.find(({ symbol }) => {
        return symbol === 'MSFT';
      });
      const googl = positions.find(({ symbol }) => {
        return symbol === 'GOOGL';
      });

      // MSFT starts with the portfolio: 2023-07-10 (331.83) vs 2021-09-16
      expect(
        msft.netPerformancePercentageWithCurrencyEffectMap['max'].toNumber()
      ).toBeCloseTo(331.83 / 89.12 - 1, 6);

      // GOOGL starts later than the portfolio: the return must be measured
      // over its own holding period (2023-01-03 to 2023-07-10), not over the
      // longer portfolio period
      const googlPeriodReturn =
        googl.netPerformancePercentageWithCurrencyEffectMap['max'].toNumber();

      expect(googlPeriodReturn).toBeCloseTo(116.45 / 89.12 - 1, 6);
      expect(googlPeriodReturn).toBeLessThan(1);
    });
  });
});
