import { DateQuery } from '@ghostfolio/api/app/portfolio/interfaces/date-query.interface';
import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT } from '@ghostfolio/common/config';
import { UpdateMarketDataDto } from '@ghostfolio/common/dtos';
import {
  getAssetProfileIdentifier,
  resetHours
} from '@ghostfolio/common/helper';
import { AssetProfileIdentifier } from '@ghostfolio/common/interfaces';

import { Injectable } from '@nestjs/common';
import {
  DataSource,
  MarketData,
  MarketDataState,
  Prisma
} from '@prisma/client';
import AwaitLock from 'await-lock';

@Injectable()
export class MarketDataService {
  private static readonly MAX_ASSET_PROFILE_IDENTIFIERS_PER_QUERY = 100;

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly redisCacheService: RedisCacheService
  ) {}

  lock = new AwaitLock();

  public async deleteMany({ dataSource, symbol }: AssetProfileIdentifier) {
    return this.prismaService.marketData.deleteMany({
      where: {
        dataSource,
        symbol
      }
    });
  }

  public async get({
    dataSource,
    date = new Date(),
    symbol
  }: DataGatheringItem): Promise<MarketData | null> {
    return await this.prismaService.marketData.findFirst({
      where: {
        dataSource,
        symbol,
        date: resetHours(date)
      }
    });
  }

  public async getLatest({
    dataSource,
    symbol
  }: AssetProfileIdentifier): Promise<MarketData | null> {
    return this.prismaService.marketData.findFirst({
      orderBy: [{ date: 'desc' }],
      where: {
        dataSource,
        symbol
      }
    });
  }

  @LogPerformance
  public async getMax({ dataSource, symbol }: AssetProfileIdentifier) {
    return this.prismaService.marketData.findFirst({
      select: {
        date: true,
        marketPrice: true
      },
      orderBy: [
        {
          marketPrice: 'desc'
        }
      ],
      where: {
        dataSource,
        symbol
      }
    });
  }

  @LogPerformance
  public async getRange({
    assetProfileIdentifiers,
    dateQuery,
    skip,
    take
  }: {
    assetProfileIdentifiers: AssetProfileIdentifier[];
    dateQuery: DateQuery;
    skip?: number;
    take?: number;
  }): Promise<MarketData[]> {
    const { dateQueryBeforeToday, dateQueryMissing } =
      this.getAdaptedDateRange(dateQuery);

    const cacheKeys = assetProfileIdentifiers.map(({ dataSource, symbol }) => {
      const quoteKey = this.redisCacheService.getQuoteKey({
        dataSource,
        symbol
      });
      const dateQueryKey =
        this.redisCacheService.getDateQueryKey(dateQueryBeforeToday);

      return `GetRange_${quoteKey}_${dateQueryKey}_${skip}_${take}`;
    });

    const cachedValues = await Promise.all(
      cacheKeys.map((cacheKey) => {
        return this.redisCacheService.get(cacheKey);
      })
    );

    const rowsByIndex: MarketData[][] = new Array(
      assetProfileIdentifiers.length
    );
    const missingIndexes: number[] = [];

    cachedValues.forEach((cachedValue, index) => {
      if (cachedValue) {
        try {
          const parsedValue =
            typeof cachedValue === 'string'
              ? JSON.parse(cachedValue)
              : cachedValue;

          rowsByIndex[index] = parsedValue.map((row) => ({
            ...row,
            date: new Date(row.date)
          }));
          return;
        } catch {}
      }

      missingIndexes.push(index);
    });

    if (missingIndexes.length > 0) {
      const uniqueIdentifiers = Array.from(
        new Map(
          missingIndexes.map((index) => {
            const identifier = assetProfileIdentifiers[index];

            return [getAssetProfileIdentifier(identifier), identifier];
          })
        ).values()
      );

      const rowsByIdentifier = new Map<string, MarketData[]>();

      for (
        let i = 0;
        i < uniqueIdentifiers.length;
        i += MarketDataService.MAX_ASSET_PROFILE_IDENTIFIERS_PER_QUERY
      ) {
        const chunk = uniqueIdentifiers.slice(
          i,
          i + MarketDataService.MAX_ASSET_PROFILE_IDENTIFIERS_PER_QUERY
        );

        const rows = await this.prismaService.marketData.findMany({
          orderBy: [{ date: 'asc' }, { symbol: 'asc' }],
          where: {
            date: dateQueryBeforeToday,
            OR: chunk.map(({ dataSource, symbol }) => {
              return {
                dataSource,
                symbol
              };
            })
          }
        });

        for (const row of rows) {
          const identifier = getAssetProfileIdentifier(row);
          let rowsOfIdentifier = rowsByIdentifier.get(identifier);

          if (!rowsOfIdentifier) {
            rowsOfIdentifier = [];
            rowsByIdentifier.set(identifier, rowsOfIdentifier);
          }

          rowsOfIdentifier.push(row);
        }
      }

      await Promise.all(
        missingIndexes.map(async (index) => {
          const identifier = assetProfileIdentifiers[index];
          const rows =
            rowsByIdentifier.get(getAssetProfileIdentifier(identifier)) ?? [];
          const start = skip ?? 0;
          const end = take !== undefined ? start + take : undefined;
          const slicedRows = rows.slice(start, end);

          rowsByIndex[index] = slicedRows;

          await this.redisCacheService.set(
            cacheKeys[index],
            JSON.stringify(slicedRows),
            12 * 60 * 60
          ); // Cache for 12 hours
        })
      );
    }

    const result = rowsByIndex.flat();

    if (dateQueryMissing) {
      const missingDateRows = await this.prismaService.marketData.findMany({
        skip,
        take,
        orderBy: [{ date: 'asc' }, { symbol: 'asc' }],
        where: {
          date: dateQueryMissing,
          OR: assetProfileIdentifiers.map(({ dataSource, symbol }) => {
            return {
              dataSource,
              symbol
            };
          })
        }
      });

      result.push(...missingDateRows);
    }

    return result;
  }

  @LogPerformance
  public async getRangeCount({
    assetProfileIdentifiers,
    dateQuery
  }: {
    assetProfileIdentifiers: AssetProfileIdentifier[];
    dateQuery: DateQuery;
  }): Promise<number> {
    return this.prismaService.marketData.count({
      where: {
        date: dateQuery,
        OR: assetProfileIdentifiers.map(({ dataSource, symbol }) => {
          return {
            dataSource,
            symbol
          };
        })
      }
    });
  }

  public async marketDataItems(params: {
    select?: Prisma.MarketDataSelectScalar;
    skip?: number;
    take?: number;
    cursor?: Prisma.MarketDataWhereUniqueInput;
    where?: Prisma.MarketDataWhereInput;
    orderBy?: Prisma.MarketDataOrderByWithRelationInput;
  }): Promise<MarketData[]> {
    const { select, skip, take, cursor, where, orderBy } = params;

    return this.prismaService.marketData.findMany({
      select,
      cursor,
      orderBy,
      skip,
      take,
      where
    });
  }

  /**
   * Atomically replace market data for a symbol within a date range.
   * Deletes existing data in the range and inserts new data within a single
   * transaction to prevent data loss if the operation fails.
   */
  public async replaceForSymbol({
    data,
    dataSource,
    symbol
  }: AssetProfileIdentifier & { data: Prisma.MarketDataUpdateInput[] }) {
    await this.prismaService.$transaction(
      async (prisma) => {
        if (data.length > 0) {
          let minTime = Infinity;
          let maxTime = -Infinity;

          for (const { date } of data) {
            const time = (date as Date).getTime();

            if (time < minTime) {
              minTime = time;
            }

            if (time > maxTime) {
              maxTime = time;
            }
          }

          const minDate = new Date(minTime);
          const maxDate = new Date(maxTime);

          await prisma.marketData.deleteMany({
            where: {
              dataSource,
              symbol,
              date: {
                gte: minDate,
                lte: maxDate
              }
            }
          });

          await prisma.marketData.createMany({
            data: data.map(
              ({ date, isCarriedForward, marketPrice, state }) => ({
                dataSource,
                symbol,
                date: date as Date,
                isCarriedForward: isCarriedForward as boolean,
                marketPrice: marketPrice as number,
                state: state as MarketDataState
              })
            ),
            skipDuplicates: true
          });
        }
      },
      { timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT }
    );
  }

  public updateAssetProfileIdentifier(
    oldAssetProfileIdentifier: AssetProfileIdentifier,
    newAssetProfileIdentifier: AssetProfileIdentifier
  ) {
    return this.prismaService.marketData.updateMany({
      data: {
        dataSource: newAssetProfileIdentifier.dataSource,
        symbol: newAssetProfileIdentifier.symbol
      },
      where: {
        dataSource: oldAssetProfileIdentifier.dataSource,
        symbol: oldAssetProfileIdentifier.symbol
      }
    });
  }

  public async updateMarketData(params: {
    data: {
      state: MarketDataState;
    } & UpdateMarketDataDto;
    where: Prisma.MarketDataWhereUniqueInput;
  }): Promise<MarketData> {
    const { data, where } = params;
    const { dataSource, date, symbol } = where.dataSource_symbol_date!;

    return this.prismaService.marketData.upsert({
      where,
      create: {
        dataSource,
        date,
        marketPrice: data.marketPrice,
        state: data.state,
        symbol
      },
      update: { marketPrice: data.marketPrice, state: data.state }
    });
  }

  /**
   * Upsert market data by imitating missing upsertMany functionality
   * with $transaction. Optionally delete market data in the same transaction.
   */
  public async updateMany({
    data,
    whereToDelete
  }: {
    data: Prisma.MarketDataUpdateInput[];
    whereToDelete?: Prisma.MarketDataWhereInput;
  }): Promise<MarketData[]> {
    const upsertPromises = data.map(
      ({ dataSource, date, isCarriedForward, marketPrice, symbol, state }) => {
        return this.prismaService.marketData.upsert({
          create: {
            dataSource: dataSource as DataSource,
            date: date as Date,
            isCarriedForward: isCarriedForward as boolean,
            marketPrice: marketPrice as number,
            state: state as MarketDataState,
            symbol: symbol as string
          },
          update: {
            isCarriedForward: (isCarriedForward ?? false) as boolean,
            marketPrice: marketPrice as number,
            state: state as MarketDataState
          },
          where: {
            dataSource_symbol_date: {
              dataSource: dataSource as DataSource,
              date: date as Date,
              symbol: symbol as string
            }
          }
        });
      }
    );

    if (!whereToDelete) {
      return this.prismaService.$transaction(upsertPromises);
    }

    const [, ...marketData] = await this.prismaService.$transaction([
      this.prismaService.marketData.deleteMany({ where: whereToDelete }),
      ...upsertPromises
    ]);

    return marketData;
  }

  private getAdaptedDateRange(dateQueryBeforeToday: DateQuery) {
    let dateQueryMissing;
    if (
      !dateQueryBeforeToday.lt ||
      dateQueryBeforeToday.lt > resetHours(new Date())
    ) {
      const startofDay = resetHours(new Date());
      dateQueryBeforeToday = {
        ...dateQueryBeforeToday,
        lt: startofDay
      } as DateQuery;
      dateQueryMissing = {
        gte: startofDay
      } as DateQuery;
    }
    return { dateQueryBeforeToday, dateQueryMissing };
  }
}
