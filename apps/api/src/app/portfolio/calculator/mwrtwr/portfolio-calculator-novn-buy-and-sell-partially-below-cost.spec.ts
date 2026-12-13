import {
  activityDummyData,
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
import { parseDate } from '@ghostfolio/common/helper';
import { Activity } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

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

function createActivity({
  date,
  quantity,
  type,
  unitPrice
}: {
  date: string;
  quantity: number;
  type: 'BUY' | 'SELL';
  unitPrice: number;
}): Activity {
  return {
    ...activityDummyData,
    assetProfile: {
      ...assetProfileDummyData,
      currency: 'CHF',
      dataSource: 'YAHOO',
      name: 'Novartis AG',
      symbol: 'NOVN.SW'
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
}

describe('PortfolioCalculator', () => {
  let portfolioCalculatorFactory: PortfolioCalculatorFactory;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(parseDate('2022-04-11').getTime());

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

  it('keeps the proportional cost basis when selling partially below the initial investment price', async () => {
    const activities: Activity[] = [
      createActivity({
        date: '2022-03-07',
        quantity: 2,
        type: 'BUY',
        unitPrice: 100
      }),
      createActivity({
        date: '2022-04-08',
        quantity: 1,
        type: 'SELL',
        unitPrice: 60
      })
    ];

    const portfolioCalculator = portfolioCalculatorFactory.createCalculator({
      activities,
      calculationType: PerformanceCalculationType.MWRTWR,
      currency: 'CHF',
      userId: userDummyData.id
    });

    const portfolioSnapshot = await portfolioCalculator.computeSnapshot();

    const [position] = portfolioSnapshot.positions;

    expect(position.investment.toNumber()).toEqual(100);
    expect(position.grossPerformance?.toNumber()).toEqual(-52.2);
    expect(position.netPerformance?.toNumber()).toEqual(-52.2);
    expect(position.netPerformancePercentage?.toNumber()).toEqual(
      -0.2689483529280705
    );

    const lastHistoricalDataItem = portfolioSnapshot.historicalData.at(-1);

    expect(lastHistoricalDataItem.totalInvestment).toEqual(100);
    expect(lastHistoricalDataItem.netPerformance).toEqual(-52.2);
    expect(lastHistoricalDataItem.netPerformanceInPercentage).toEqual(-0.261);

    expect(
      position.netPerformancePercentageWithCurrencyEffectMap.max.toNumber()
    ).toEqual(-0.2689483529280705);
  });

  it('does not report a performance percentage below -100 for a loss on a partial sell', async () => {
    const activities: Activity[] = [
      createActivity({
        date: '2022-03-07',
        quantity: 10,
        type: 'BUY',
        unitPrice: 100
      }),
      createActivity({
        date: '2022-04-08',
        quantity: 9,
        type: 'SELL',
        unitPrice: 10
      })
    ];

    const portfolioCalculator = portfolioCalculatorFactory.createCalculator({
      activities,
      calculationType: PerformanceCalculationType.MWRTWR,
      currency: 'CHF',
      userId: userDummyData.id
    });

    const portfolioSnapshot = await portfolioCalculator.computeSnapshot();

    const [position] = portfolioSnapshot.positions;

    const netPerformancePercentage =
      position.netPerformancePercentageWithCurrencyEffectMap.max.toNumber();

    expect(netPerformancePercentage).toBeGreaterThan(-1);
    expect(netPerformancePercentage).toBeCloseTo(-0.8351, 4);
  });
});
