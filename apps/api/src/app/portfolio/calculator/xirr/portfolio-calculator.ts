import { MwrTwrPortfolioCalculator } from '@ghostfolio/api/app/portfolio/calculator/mwrtwr/portfolio-calculator';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

export class XirrPortfolioCalculator extends MwrTwrPortfolioCalculator {
  protected override getPerformanceCalculationType() {
    return PerformanceCalculationType.XIRR;
  }

  protected override isAnnualized(): boolean {
    return true;
  }
}
