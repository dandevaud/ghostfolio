import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import {
  getAssetProfileIdentifier,
  resetHours
} from '@ghostfolio/common/helper';
import {
  AssetProfileIdentifier,
  DataProviderInfo,
  ResponseError
} from '@ghostfolio/common/interfaces';

import { utc } from '@date-fns/utc';
import { Injectable } from '@nestjs/common';
import { Type as ActivityType } from '@prisma/client';
import { isBefore, isSameDay } from 'date-fns';

import { GetValueObject } from './interfaces/get-value-object.interface';
import { GetValuesObject } from './interfaces/get-values-object.interface';
import { GetValuesParams } from './interfaces/get-values-params.interface';

@Injectable()
export class CurrentRateService {
  private static readonly MARKET_DATA_PAGE_SIZE = 50000;

  public constructor(
    private readonly activitiesService: ActivitiesService,
    private readonly dataProviderService: DataProviderService,
    private readonly marketDataService: MarketDataService
  ) {}

  @LogPerformance
  public async getValues({
    assetProfileIdentifiersWithQuotes,
    dataGatheringItems,
    dateQuery,
    subscriptionType
  }: GetValuesParams): Promise<GetValuesObject> {
    const dataProviderInfos: DataProviderInfo[] = [];
    const today = resetHours(new Date());

    const includesToday =
      (!dateQuery.lt || isBefore(new Date(), dateQuery.lt)) &&
      (!dateQuery.gte || isBefore(dateQuery.gte, new Date())) &&
      (!dateQuery.in || this.containsToday({ today, dates: dateQuery.in }));

    const quoteErrors: ResponseError['errors'] = [];
    const values: GetValueObject[] = [];
    const seenValueKeys = new Set<string>();
    const latestValueByAssetProfileIdentifier = new Map<
      string,
      GetValueObject
    >();
    const todayValueByAssetProfileIdentifier = new Map<
      string,
      GetValueObject
    >();

    const addValue = (value: GetValueObject) => {
      const assetProfileIdentifier = getAssetProfileIdentifier(value);
      const valueKey = `${value.date.getTime()}-${assetProfileIdentifier}`;

      if (seenValueKeys.has(valueKey)) {
        return;
      }

      seenValueKeys.add(valueKey);
      values.push(value);

      if (isSameDay(value.date, today, { in: utc })) {
        todayValueByAssetProfileIdentifier.set(assetProfileIdentifier, value);
      }

      if (value.marketPrice) {
        const latestValue = latestValueByAssetProfileIdentifier.get(
          assetProfileIdentifier
        );

        if (!latestValue || value.date > latestValue.date) {
          latestValueByAssetProfileIdentifier.set(
            assetProfileIdentifier,
            value
          );
        }
      }
    };

    if (includesToday) {
      const quotes = await this.dataProviderService.getQuotes({
        subscriptionType,
        items: assetProfileIdentifiersWithQuotes
      });

      for (const { dataSource, symbol } of assetProfileIdentifiersWithQuotes) {
        const quote = quotes[getAssetProfileIdentifier({ dataSource, symbol })];

        if (quote?.dataProviderInfo) {
          dataProviderInfos.push(quote.dataProviderInfo);
        }

        if (quote?.marketPrice) {
          addValue({
            dataSource,
            symbol,
            date: today,
            marketPrice: quote.marketPrice
          });
        } else {
          quoteErrors.push({
            dataSource,
            symbol
          });
        }
      }
    }

    const assetProfileIdentifiers: AssetProfileIdentifier[] =
      dataGatheringItems.map(({ dataSource, symbol }) => {
        return { dataSource, symbol };
      });

    const marketDataCount = await this.marketDataService.getRangeCount({
      assetProfileIdentifiers,
      dateQuery
    });

    for (
      let i = 0;
      i < marketDataCount;
      i += CurrentRateService.MARKET_DATA_PAGE_SIZE
    ) {
      // Use page size to limit the number of records fetched at once
      const data = await this.marketDataService.getRange({
        assetProfileIdentifiers,
        dateQuery,
        skip: i,
        take: CurrentRateService.MARKET_DATA_PAGE_SIZE
      });
      data
        .map(({ dataSource, date, marketPrice, symbol }) => ({
          dataSource,
          date,
          marketPrice,
          symbol
        }))
        .forEach(addValue);
    }

    if (includesToday) {
      const assetProfileIdentifiersForFallback = new Map<
        string,
        AssetProfileIdentifier
      >();

      for (const { dataSource, symbol } of [
        ...quoteErrors,
        ...dataGatheringItems
      ]) {
        const assetProfileIdentifier = getAssetProfileIdentifier({
          dataSource,
          symbol
        });

        if (!assetProfileIdentifiersForFallback.has(assetProfileIdentifier)) {
          assetProfileIdentifiersForFallback.set(assetProfileIdentifier, {
            dataSource,
            symbol
          });
        }
      }

      for (const [
        assetProfileIdentifier,
        { dataSource, symbol }
      ] of assetProfileIdentifiersForFallback) {
        const todayValue = todayValueByAssetProfileIdentifier.get(
          assetProfileIdentifier
        );

        if (todayValue) {
          const latestValue = latestValueByAssetProfileIdentifier.get(
            assetProfileIdentifier
          );

          if (latestValue) {
            todayValue.marketPrice = latestValue.marketPrice;
          }

          continue;
        }

        try {
          // Fallback to the latest available historical market price which is
          // usually already part of the loaded values
          let marketPrice = latestValueByAssetProfileIdentifier.get(
            assetProfileIdentifier
          )?.marketPrice;

          if (!marketPrice) {
            const latestMarketData = await this.marketDataService.getLatest({
              dataSource,
              symbol
            });

            marketPrice = latestMarketData?.marketPrice;
          }

          if (!marketPrice) {
            // Fallback to unit price of latest buy or sell activity
            const latestActivity =
              await this.activitiesService.getLatestActivity({
                dataSource,
                symbol,
                types: [ActivityType.BUY, ActivityType.SELL]
              });

            marketPrice = latestActivity?.unitPrice ?? 0;
          }

          addValue({
            dataSource,
            marketPrice,
            symbol,
            date: today
          });
        } catch {}
      }
    }

    return {
      dataProviderInfos,
      errors: quoteErrors.map(({ dataSource, symbol }) => {
        return { dataSource, symbol };
      }),
      values
    };
  }

  private containsToday({
    dates,
    today
  }: {
    dates: Date[];
    today: Date;
  }): boolean {
    return dates.some((date) => {
      return isSameDay(date, today, { in: utc });
    });
  }
}
