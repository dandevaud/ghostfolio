import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import {
  DEFAULT_CURRENCY,
  DERIVED_CURRENCIES,
  PROPERTY_CURRENCIES
} from '@ghostfolio/common/config';
import {
  DATE_FORMAT,
  getAssetProfileIdentifier,
  getStartOfUtcDateOfYesterday,
  resetHours
} from '@ghostfolio/common/helper';
import { DataProviderHistoricalResponse } from '@ghostfolio/common/interfaces';
import { AssetProfileIdentifier } from '@ghostfolio/common/interfaces';

import { utc } from '@date-fns/utc';
import { Injectable, Logger } from '@nestjs/common';
import { MarketData } from '@prisma/client';
import {
  eachDayOfInterval,
  format,
  isBefore,
  isToday,
  subDays
} from 'date-fns';
import { isNumber } from 'lodash-es';
import ms from 'ms';

import { ExchangeRatesByCurrency } from './interfaces/exchange-rate-data.interface';

@Injectable()
export class ExchangeRateDataService {
  private readonly logger = new Logger(ExchangeRateDataService.name);

  private currencies: string[] = [];
  private currencyPairs: DataGatheringItem[] = [];
  private derivedCurrencyFactors: { [currencyPair: string]: number } = {};
  private exchangeRates: { [currencyPair: string]: number } = {};

  public constructor(
    private readonly dataProviderService: DataProviderService,
    private readonly marketDataService: MarketDataService,
    private readonly prismaService: PrismaService,
    private readonly propertyService: PropertyService
  ) {}

  @LogPerformance
  public async getExchangeRatesByCurrency({
    currencies,
    endDate = new Date(),
    startDate,
    targetCurrency
  }: {
    currencies: string[];
    endDate?: Date;
    startDate: Date;
    targetCurrency: string;
  }): Promise<ExchangeRatesByCurrency> {
    if (!startDate) {
      return {};
    }

    const exchangeRatesByCurrency: {
      [currency: string]: { [dateString: string]: number };
    } = {};

    const currencyMarketData =
      await this.getMarketDataForAllPossibleCurrencyCombinations(
        currencies,
        targetCurrency,
        startDate,
        endDate
      );

    const marketDataBySymbol = this.indexMarketDataBySymbol(currencyMarketData);
    const firstActivityDatesByCurrency =
      await this.getFirstActivityDatesForCurrencies([
        ...currencies,
        targetCurrency
      ]);

    for (const currency of currencies) {
      exchangeRatesByCurrency[`${currency}${targetCurrency}`] =
        await this.getExchangeRates({
          startDate,
          currencyFrom: currency,
          currencyTo: targetCurrency,
          currencyMarketData: marketDataBySymbol,
          firstActivityDatesByCurrency
        });

      const dateStrings = Object.keys(
        exchangeRatesByCurrency[`${currency}${targetCurrency}`]
      );
      const lastDateString = dateStrings.reduce((a, b) => {
        return a > b ? a : b;
      }, '');

      let previousExchangeRate =
        exchangeRatesByCurrency[`${currency}${targetCurrency}`]?.[
          lastDateString
        ] ?? 1;

      // Start from the most recent date and fill in missing exchange rates
      // using the latest available rate
      for (
        let date = endDate;
        !isBefore(date, startDate);
        date = subDays(resetHours(date), 1)
      ) {
        const dateString = format(date, DATE_FORMAT);

        // Check if the exchange rate for the current date is missing
        if (
          isNaN(
            exchangeRatesByCurrency[`${currency}${targetCurrency}`][dateString]
          )
        ) {
          // If missing, fill with the previous exchange rate
          exchangeRatesByCurrency[`${currency}${targetCurrency}`][dateString] =
            previousExchangeRate;

          if (
            currency === DEFAULT_CURRENCY &&
            currency !== targetCurrency &&
            isBefore(date, new Date())
          ) {
            this.logger.error(
              `No exchange rate has been found for ${currency}${targetCurrency} at ${dateString}`
            );
          }
        } else {
          // If available, update the previous exchange rate
          previousExchangeRate =
            exchangeRatesByCurrency[`${currency}${targetCurrency}`][dateString];
        }
      }
    }

    return exchangeRatesByCurrency;
  }

  @LogPerformance
  private async getMarketDataForAllPossibleCurrencyCombinations(
    currencies: string[],
    targetCurrency: string,
    startDate: Date,
    endDate: Date
  ) {
    if (currencies.every((currency) => currency === targetCurrency)) {
      return [];
    }
    const dataSource = this.dataProviderService.getDataSourceForExchangeRates();

    const currencyProfiles = currencies.reduce((acc, currency) => {
      {
        if (currency !== targetCurrency) {
          acc.push({
            dataSource,
            symbol: `${currency}${targetCurrency}`
          });
          acc.push({
            dataSource,
            symbol: `${DEFAULT_CURRENCY}${targetCurrency}`
          });
          acc.push({
            dataSource,
            symbol: `${DEFAULT_CURRENCY}${currency}`
          });
        }
        return acc;
      }
    }, [] as AssetProfileIdentifier[]);

    const currencyMarketData = await this.marketDataService.getRange({
      assetProfileIdentifiers: currencyProfiles,
      dateQuery: { gte: startDate, lt: endDate }
    });
    return currencyMarketData;
  }

  private indexMarketDataBySymbol(
    currencyMarketData: MarketData[]
  ): Map<string, Map<string, number>> {
    const marketDataBySymbol = new Map<string, Map<string, number>>();

    for (const { date, marketPrice, symbol } of currencyMarketData) {
      let marketDataByDate = marketDataBySymbol.get(symbol);

      if (!marketDataByDate) {
        marketDataByDate = new Map();
        marketDataBySymbol.set(symbol, marketDataByDate);
      }

      marketDataByDate.set(format(date, DATE_FORMAT), marketPrice);
    }

    return marketDataBySymbol;
  }

  private async getFirstActivityDatesForCurrencies(
    currencies: string[]
  ): Promise<Map<string, Date>> {
    const symbolProfiles = await this.prismaService.symbolProfile.findMany({
      select: { id: true, currency: true },
      where: {
        currency: {
          in: Array.from(new Set(currencies))
        }
      }
    });

    const currencyBySymbolProfileId = new Map<string, string>(
      symbolProfiles.map(({ currency, id }) => {
        return [id, currency];
      })
    );
    const firstActivityDateByCurrency = new Map<string, Date>();

    if (symbolProfiles.length > 0) {
      const firstActivityDates = await this.prismaService.order.groupBy({
        by: ['symbolProfileId'],
        _min: {
          date: true
        },
        where: {
          symbolProfileId: {
            in: symbolProfiles.map(({ id }) => {
              return id;
            })
          }
        }
      });

      for (const { _min, symbolProfileId } of firstActivityDates) {
        const currency = currencyBySymbolProfileId.get(symbolProfileId);

        if (currency && _min.date) {
          const currentFirstActivityDate =
            firstActivityDateByCurrency.get(currency);

          if (
            !currentFirstActivityDate ||
            _min.date < currentFirstActivityDate
          ) {
            firstActivityDateByCurrency.set(currency, _min.date);
          }
        }
      }
    }

    return firstActivityDateByCurrency;
  }

  public getCurrencies() {
    return this.currencies?.length > 0 ? this.currencies : [DEFAULT_CURRENCY];
  }

  public getCurrencyPairs() {
    return this.currencyPairs;
  }

  public hasCurrencyPair(currency1: string, currency2: string) {
    return this.currencyPairs.some(({ symbol }) => {
      return (
        symbol === `${currency1}${currency2}` ||
        symbol === `${currency2}${currency1}`
      );
    });
  }

  public async initialize() {
    this.currencies = await this.prepareCurrencies();
    this.currencyPairs = [];
    this.derivedCurrencyFactors = {};
    this.exchangeRates = {};

    for (const { currency, factor, rootCurrency } of DERIVED_CURRENCIES) {
      this.derivedCurrencyFactors[`${currency}${rootCurrency}`] = 1 / factor;
      this.derivedCurrencyFactors[`${rootCurrency}${currency}`] = factor;
    }

    for (const {
      currency1,
      currency2,
      dataSource
    } of this.prepareCurrencyPairs(this.currencies)) {
      this.currencyPairs.push({
        dataSource,
        symbol: `${currency1}${currency2}`
      });
    }

    await this.loadCurrencies();
  }

  public async loadCurrencies() {
    const startOfUtcDateOfYesterday = getStartOfUtcDateOfYesterday();

    const dateStringOfYesterday = format(
      startOfUtcDateOfYesterday,
      DATE_FORMAT,
      { in: utc }
    );

    const historicalData = await this.dataProviderService.getHistorical({
      assetProfileIdentifiers: this.currencyPairs,
      from: startOfUtcDateOfYesterday,
      to: startOfUtcDateOfYesterday
    });

    const quotes = await this.dataProviderService.getQuotes({
      items: this.currencyPairs.map(({ dataSource, symbol }) => {
        return { dataSource, symbol };
      }),
      requestTimeout: ms('30 seconds')
    });

    const result: {
      [symbol: string]: { [date: string]: DataProviderHistoricalResponse };
    } = {};

    for (const { dataSource, symbol } of this.currencyPairs) {
      const assetProfileIdentifier = getAssetProfileIdentifier({
        dataSource,
        symbol
      });

      if (historicalData[assetProfileIdentifier]) {
        result[symbol] = historicalData[assetProfileIdentifier];
      }

      const quote = quotes[assetProfileIdentifier];

      if (isNumber(quote?.marketPrice)) {
        result[symbol] = {
          [dateStringOfYesterday]: {
            marketPrice: quote.marketPrice
          }
        };
      }
    }

    const resultExtended = result;

    for (const symbol of Object.keys(result)) {
      const [currency1, currency2] = symbol.match(/.{1,3}/g) ?? [];
      const [date] = Object.keys(result[symbol]);

      // Calculate the opposite direction
      resultExtended[`${currency2}${currency1}`] = {
        [date]: {
          marketPrice: 1 / result[symbol][date].marketPrice
        }
      };
    }

    for (const symbol of Object.keys(resultExtended)) {
      const [currency1, currency2] = symbol.match(/.{1,3}/g) ?? [];

      this.exchangeRates[symbol] =
        resultExtended[symbol]?.[dateStringOfYesterday]?.marketPrice;

      if (!this.exchangeRates[symbol]) {
        // Not found, calculate indirectly via base currency
        this.exchangeRates[symbol] =
          resultExtended[`${currency1}${DEFAULT_CURRENCY}`]?.[
            dateStringOfYesterday
          ]?.marketPrice *
          resultExtended[`${DEFAULT_CURRENCY}${currency2}`]?.[
            dateStringOfYesterday
          ]?.marketPrice;

        // Calculate the opposite direction
        this.exchangeRates[`${currency2}${currency1}`] =
          1 / this.exchangeRates[symbol];
      }
    }
  }

  public toCurrency(
    aValue: number,
    aFromCurrency: string,
    aToCurrency: string
  ) {
    if (aValue === 0) {
      return 0;
    }

    let factor: number;

    if (aFromCurrency === aToCurrency) {
      factor = 1;
    } else {
      if (this.exchangeRates[`${aFromCurrency}${aToCurrency}`]) {
        factor = this.exchangeRates[`${aFromCurrency}${aToCurrency}`];
      } else {
        // Calculate indirectly via base currency
        const factor1 =
          this.exchangeRates[`${aFromCurrency}${DEFAULT_CURRENCY}`];
        const factor2 = this.exchangeRates[`${DEFAULT_CURRENCY}${aToCurrency}`];

        factor = factor1 * factor2;
      }
    }

    if (isNumber(factor) && !isNaN(factor)) {
      return factor * aValue;
    }

    // Fallback with error, if currencies are not available
    this.logger.error(
      `No exchange rate has been found for ${aFromCurrency}${aToCurrency}`
    );

    return aValue;
  }

  public async toCurrencyAtDate(
    aValue: number,
    aFromCurrency: string,
    aToCurrency: string,
    aDate: Date
  ) {
    if (aValue === 0) {
      return 0;
    }

    if (isToday(aDate)) {
      return this.toCurrency(aValue, aFromCurrency, aToCurrency);
    }

    const derivedCurrencyFactor =
      this.derivedCurrencyFactors[`${aFromCurrency}${aToCurrency}`];
    let factor: number | undefined;

    if (aFromCurrency === aToCurrency) {
      factor = 1;
    } else if (derivedCurrencyFactor) {
      factor = derivedCurrencyFactor;
    } else {
      const dataSource =
        this.dataProviderService.getDataSourceForExchangeRates();
      const symbol = `${aFromCurrency}${aToCurrency}`;

      const marketData = await this.marketDataService.get({
        dataSource,
        symbol,
        date: aDate
      });

      if (marketData?.marketPrice) {
        factor = marketData?.marketPrice;
      } else {
        // Calculate indirectly via base currency

        let marketPriceBaseCurrencyFromCurrency: number | undefined;
        let marketPriceBaseCurrencyToCurrency: number | undefined;

        try {
          if (aFromCurrency === DEFAULT_CURRENCY) {
            marketPriceBaseCurrencyFromCurrency = 1;
          } else {
            marketPriceBaseCurrencyFromCurrency = (
              await this.marketDataService.get({
                dataSource,
                date: aDate,
                symbol: `${DEFAULT_CURRENCY}${aFromCurrency}`
              })
            )?.marketPrice;
          }
        } catch {}

        try {
          if (aToCurrency === DEFAULT_CURRENCY) {
            marketPriceBaseCurrencyToCurrency = 1;
          } else {
            marketPriceBaseCurrencyToCurrency = (
              await this.marketDataService.get({
                dataSource,
                date: aDate,
                symbol: `${DEFAULT_CURRENCY}${aToCurrency}`
              })
            )?.marketPrice;
          }
        } catch {}

        if (
          isNumber(marketPriceBaseCurrencyFromCurrency) &&
          isNumber(marketPriceBaseCurrencyToCurrency)
        ) {
          // Calculate the opposite direction
          factor =
            (1 / marketPriceBaseCurrencyFromCurrency) *
            marketPriceBaseCurrencyToCurrency;
        }
      }
    }

    if (isNumber(factor) && !isNaN(factor)) {
      return factor * aValue;
    }

    this.logger.error(
      `No exchange rate has been found for ${aFromCurrency}${aToCurrency} at ${format(
        aDate,
        DATE_FORMAT
      )}`
    );

    return undefined;
  }

  public async toCurrencyAtDateBulk(
    conversions: {
      value: number;
      fromCurrency: string;
      toCurrency: string;
      date: Date;
    }[]
  ): Promise<(number | undefined)[]> {
    const dataSource = this.dataProviderService.getDataSourceForExchangeRates();
    const dbConversions: {
      index: number;
      fromCurrency: string;
      toCurrency: string;
    }[] = [];
    const symbols = new Set<string>();
    const dates = new Set<number>();
    const result: (number | undefined)[] = new Array(conversions.length);

    for (const [
      index,
      { value, fromCurrency, toCurrency, date }
    ] of conversions.entries()) {
      if (value === 0) {
        result[index] = 0;
        continue;
      }

      if (isToday(date)) {
        result[index] = this.toCurrency(value, fromCurrency, toCurrency);
        continue;
      }

      const derivedCurrencyFactor =
        this.derivedCurrencyFactors[`${fromCurrency}${toCurrency}`];

      if (fromCurrency === toCurrency) {
        result[index] = value;
      } else if (derivedCurrencyFactor) {
        result[index] = derivedCurrencyFactor * value;
      } else {
        dbConversions.push({ index, fromCurrency, toCurrency });
        symbols.add(`${fromCurrency}${toCurrency}`);

        if (fromCurrency !== DEFAULT_CURRENCY) {
          symbols.add(`${DEFAULT_CURRENCY}${fromCurrency}`);
        }

        if (toCurrency !== DEFAULT_CURRENCY) {
          symbols.add(`${DEFAULT_CURRENCY}${toCurrency}`);
        }

        dates.add(resetHours(date).getTime());
      }
    }

    if (dbConversions.length > 0) {
      const marketData = await this.marketDataService.marketDataItems({
        where: {
          dataSource,
          date: {
            in: Array.from(dates, (time) => new Date(time))
          },
          symbol: {
            in: Array.from(symbols)
          }
        }
      });

      const marketDataByKey = new Map<string, number>();

      for (const { date, marketPrice, symbol } of marketData) {
        marketDataByKey.set(
          `${symbol}|${resetHours(date).getTime()}`,
          marketPrice
        );
      }

      for (const { index, fromCurrency, toCurrency } of dbConversions) {
        const date = conversions[index].date;
        const dateKey = resetHours(date).getTime();
        const directFactor = marketDataByKey.get(
          `${fromCurrency}${toCurrency}|${dateKey}`
        );

        if (directFactor) {
          result[index] = directFactor * conversions[index].value;
          continue;
        }

        const marketPriceBaseCurrencyFromCurrency =
          fromCurrency === DEFAULT_CURRENCY
            ? 1
            : marketDataByKey.get(
                `${DEFAULT_CURRENCY}${fromCurrency}|${dateKey}`
              );
        const marketPriceBaseCurrencyToCurrency =
          toCurrency === DEFAULT_CURRENCY
            ? 1
            : marketDataByKey.get(
                `${DEFAULT_CURRENCY}${toCurrency}|${dateKey}`
              );

        const factor =
          marketPriceBaseCurrencyFromCurrency &&
          marketPriceBaseCurrencyToCurrency
            ? (1 / marketPriceBaseCurrencyFromCurrency) *
              marketPriceBaseCurrencyToCurrency
            : undefined;

        if (isNumber(factor) && !isNaN(factor)) {
          result[index] = factor * conversions[index].value;
        } else {
          this.logger.error(
            `No exchange rate has been found for ${fromCurrency}${toCurrency} at ${format(
              date,
              DATE_FORMAT
            )}`
          );

          result[index] = undefined;
        }
      }
    }

    return result;
  }

  private async getExchangeRates({
    currencyFrom,
    currencyTo,
    endDate = new Date(),
    firstActivityDatesByCurrency,
    startDate,
    currencyMarketData
  }: {
    currencyFrom: string;
    currencyTo: string;
    endDate?: Date;
    firstActivityDatesByCurrency: Map<string, Date>;
    startDate: Date;
    currencyMarketData: Map<string, Map<string, number>>;
  }) {
    const firstCurrencyDate =
      firstActivityDatesByCurrency.get(currencyFrom) ?? new Date(0);
    const firstTargetCurrencyDate =
      firstActivityDatesByCurrency.get(currencyTo) ?? new Date(0);

    if (
      isBefore(startDate, firstCurrencyDate) ||
      isBefore(startDate, firstTargetCurrencyDate)
    ) {
      startDate =
        firstCurrencyDate > firstTargetCurrencyDate
          ? firstCurrencyDate
          : firstTargetCurrencyDate;
    }
    const dates = eachDayOfInterval({ end: endDate, start: startDate });
    const factors: { [dateString: string]: number } = {};

    if (currencyFrom === currencyTo) {
      for (const date of dates) {
        factors[format(date, DATE_FORMAT)] = 1;
      }

      return factors;
    }

    const derivedCurrencyFactor =
      this.derivedCurrencyFactors[`${currencyFrom}${currencyTo}`];

    if (derivedCurrencyFactor) {
      for (const date of dates) {
        factors[format(date, DATE_FORMAT)] = derivedCurrencyFactor;
      }

      return factors;
    }

    const symbol = `${currencyFrom}${currencyTo}`;

    const marketData = currencyMarketData.get(symbol);

    if (marketData && marketData.size > 0) {
      for (const [dateString, marketPrice] of marketData) {
        factors[dateString] = marketPrice;
      }
    } else {
      // Calculate indirectly via base currency

      const marketPriceBaseCurrencyFromCurrency =
        currencyFrom === DEFAULT_CURRENCY
          ? undefined
          : currencyMarketData.get(`${DEFAULT_CURRENCY}${currencyFrom}`);
      const marketPriceBaseCurrencyToCurrency =
        currencyTo === DEFAULT_CURRENCY
          ? undefined
          : currencyMarketData.get(`${DEFAULT_CURRENCY}${currencyTo}`);

      for (const date of dates) {
        const dateString = format(date, DATE_FORMAT);

        try {
          const marketPriceFrom =
            currencyFrom === DEFAULT_CURRENCY
              ? 1
              : (marketPriceBaseCurrencyFromCurrency?.get(dateString) ?? NaN);
          const marketPriceTo =
            currencyTo === DEFAULT_CURRENCY
              ? 1
              : (marketPriceBaseCurrencyToCurrency?.get(dateString) ?? NaN);

          const factor = (1 / marketPriceFrom) * marketPriceTo;

          if (isNaN(factor)) {
            throw new Error('Exchange rate is not a number');
          } else {
            factors[dateString] = factor;
          }
        } catch {
          let errorMessage = `No exchange rate has been found for ${currencyFrom}${currencyTo} at ${dateString}. Please complement market data for ${DEFAULT_CURRENCY}${currencyFrom}`;

          if (DEFAULT_CURRENCY !== currencyTo) {
            errorMessage = `${errorMessage} and ${DEFAULT_CURRENCY}${currencyTo}`;
          }

          this.logger.error(`${errorMessage}.`);
        }
      }
    }

    return factors;
  }

  private async prepareCurrencies(): Promise<string[]> {
    let currencies: string[] = [DEFAULT_CURRENCY];

    (
      await this.prismaService.account.findMany({
        distinct: ['currency'],
        orderBy: [{ currency: 'asc' }],
        select: { currency: true },
        where: {
          currency: {
            not: null
          }
        }
      })
    ).forEach(({ currency }) => {
      if (currency) {
        currencies.push(currency);
      }
    });

    (
      await this.prismaService.symbolProfile.findMany({
        distinct: ['currency'],
        orderBy: [{ currency: 'asc' }],
        select: { currency: true }
      })
    ).forEach(({ currency }) => {
      currencies.push(currency);
    });

    const customCurrencies =
      await this.propertyService.getByKey<string[]>(PROPERTY_CURRENCIES);

    if (customCurrencies?.length > 0) {
      currencies = currencies.concat(customCurrencies);
    }

    // Add derived currencies
    currencies.push('USX');

    for (const { currency, rootCurrency } of DERIVED_CURRENCIES) {
      if (currencies.includes(currency) || currencies.includes(rootCurrency)) {
        currencies.push(currency);
        currencies.push(rootCurrency);
      }
    }

    return Array.from(new Set(currencies)).filter(Boolean).sort();
  }

  private prepareCurrencyPairs(aCurrencies: string[]) {
    return aCurrencies
      .filter((currency) => {
        return currency !== DEFAULT_CURRENCY;
      })
      .map((currency) => {
        return {
          currency1: DEFAULT_CURRENCY,
          currency2: currency,
          dataSource: this.dataProviderService.getDataSourceForExchangeRates(),
          symbol: `${DEFAULT_CURRENCY}${currency}`
        };
      });
  }
}
