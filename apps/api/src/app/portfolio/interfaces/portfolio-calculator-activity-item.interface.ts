import { Big } from 'big.js';

import { PortfolioCalculatorActivity } from './portfolio-calculator-activity.interface';

export interface PortfolioCalculatorActivityItem extends PortfolioCalculatorActivity {
  feeInBaseCurrencyWithCurrencyEffect?: Big;
  itemType?: 'end' | 'price' | 'start';
  unitPriceFromMarketData?: Big;
  unitPriceInBaseCurrency?: Big;
  unitPriceInBaseCurrencyWithCurrencyEffect?: Big;
}

export interface WithCurrencyEffect<T> {
  Value: T;
  WithCurrencyEffect: T;
}
