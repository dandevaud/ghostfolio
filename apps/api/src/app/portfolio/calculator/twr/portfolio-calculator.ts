import { PortfolioCalculatorExtended } from '@ghostfolio/api/app/portfolio/calculator/portfolio-calculator-extended';
import { HoldingPerformance } from '@ghostfolio/api/app/portfolio/interfaces/holding-performance.interface';
import { PerformancePercentages } from '@ghostfolio/api/app/portfolio/types/performance-percentages.type';
import { AssetProfileIdentifier } from '@ghostfolio/common/interfaces';
import { PortfolioSnapshot } from '@ghostfolio/common/models';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import Big from 'big.js';

export class TwrPortfolioCalculator extends PortfolioCalculatorExtended {
  protected calculateOverallPerformance(): PortfolioSnapshot {
    throw new Error('Method not implemented.');
  }

  protected calculatePerformancePercentages(): {
    [date: string]: PerformancePercentages;
  } {
    throw new Error('Method not implemented.');
  }

  protected calculatePerformancePercentagesForDateRange(): {
    [date: string]: PerformancePercentages;
  } {
    throw new Error('Method not implemented.');
  }

  protected getHoldingPerformance(
    _params: {
      chartDates: string[];
      end: Date;
      exchangeRates: { [dateString: string]: number };
      marketSymbolMap: {
        [date: string]: { [assetProfileIdentifier: string]: Big };
      };
      start: Date;
    } & AssetProfileIdentifier
  ): HoldingPerformance {
    throw new Error(
      'Method not implemented. {' + JSON.stringify(_params) + '}'
    );
  }

  protected getPerformanceCalculationType() {
    return PerformanceCalculationType.TWR;
  }
}
