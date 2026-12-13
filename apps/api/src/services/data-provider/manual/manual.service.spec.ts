import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { FetchService } from '@ghostfolio/api/services/fetch/fetch.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { EnhancedAssetProfile } from '@ghostfolio/common/interfaces';

import { DataSource } from '@prisma/client';

import { ManualService } from './manual.service';

jest.mock('@ghostfolio/api/services/fetch/fetch.service', () => {
  return {
    FetchService: jest.fn()
  };
});

describe('ManualService', () => {
  let manualService: ManualService;
  let prismaService: {
    $transaction: jest.Mock;
    marketData: {
      findMany: jest.Mock;
    };
  };
  let symbolProfileService: SymbolProfileService;

  beforeEach(() => {
    prismaService = {
      $transaction: jest.fn(),
      marketData: {
        findMany: jest.fn()
      }
    };

    symbolProfileService = new SymbolProfileService({} as PrismaService);

    manualService = new ManualService(
      {} as ConfigurationService,
      {} as FetchService,
      prismaService as unknown as PrismaService,
      symbolProfileService
    );
  });

  describe('getQuotes', () => {
    it('should use the latest market price of each symbol of the manual data source', async () => {
      const latestMarketPrices: { [symbol: string]: number } = {
        A: 13,
        B: 22
      };

      prismaService.$transaction.mockImplementation((promises) => {
        return Promise.all(promises);
      });

      prismaService.marketData.findMany.mockImplementation(
        ({ where: { symbol } }) => {
          return Promise.resolve(
            symbol.in
              .filter((symbol) => {
                return latestMarketPrices[symbol] !== undefined;
              })
              .map((symbol) => {
                return { symbol, marketPrice: latestMarketPrices[symbol] };
              })
          );
        }
      );

      jest.spyOn(symbolProfileService, 'getSymbolProfiles').mockResolvedValue(
        ['A', 'B', 'C'].map((symbol) => {
          return { symbol, currency: 'USD' };
        }) as EnhancedAssetProfile[]
      );

      const quotes = await manualService.getQuotes({
        symbols: ['A', 'B', 'C']
      });

      expect(prismaService.marketData.findMany).toHaveBeenCalledWith({
        distinct: ['symbol'],
        orderBy: { date: 'desc' },
        take: 3,
        where: {
          dataSource: DataSource.MANUAL,
          symbol: { in: ['A', 'B', 'C'] }
        }
      });

      expect(quotes).toEqual({
        A: {
          currency: 'USD',
          dataSource: DataSource.MANUAL,
          marketPrice: 13,
          marketState: 'delayed'
        },
        B: {
          currency: 'USD',
          dataSource: DataSource.MANUAL,
          marketPrice: 22,
          marketState: 'delayed'
        },
        // Without market data
        C: {
          currency: 'USD',
          dataSource: DataSource.MANUAL,
          marketPrice: 0,
          marketState: 'delayed'
        }
      });
    });
  });
});
