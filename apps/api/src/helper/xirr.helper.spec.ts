import { addDays, addYears, differenceInDays } from 'date-fns';

import { calculatePeriodIrr, calculateXirr } from './xirr.helper';

const BASE_DATE = new Date('2022-01-01T00:00:00.000Z');

describe('xirr.helper', () => {
  describe('calculateXirr', () => {
    it('should return the rate of a cash flow after one year', () => {
      const rate = calculateXirr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 110, date: addYears(BASE_DATE, 1) }
        ]
      });

      expect(rate).toBeCloseTo(0.1, 10);
    });

    it('should return the rate of a cash flow after two years', () => {
      const rate = calculateXirr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 121, date: addYears(BASE_DATE, 2) }
        ]
      });

      expect(rate).toBeCloseTo(0.1, 10);
    });

    it('should consider the date of each cash flow', () => {
      const rate = calculateXirr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 10, date: addYears(BASE_DATE, 1) },
          { amount: 110, date: addYears(BASE_DATE, 2) }
        ]
      });

      expect(rate).toBeCloseTo(0.1, 10);
    });

    it('should return a negative rate in case of a loss', () => {
      const rate = calculateXirr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 90, date: addYears(BASE_DATE, 1) }
        ]
      });

      expect(rate).toBeCloseTo(-0.1, 10);
    });

    it('should return 0 if nothing is gained', () => {
      const rate = calculateXirr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 100, date: addYears(BASE_DATE, 1) }
        ]
      });

      expect(rate).toBeCloseTo(0, 10);
    });

    it('should return a rate of more than 100', () => {
      const cashFlows = [
        { amount: -151.6, date: BASE_DATE },
        { amount: 84.43, date: addDays(BASE_DATE, 7) },
        { amount: 87.8, date: addDays(BASE_DATE, 10) }
      ];

      const rate = calculateXirr({ cashFlows });

      expect(rate).toBeGreaterThan(100);

      const netPresentValue = cashFlows.reduce((sum, { amount, date }) => {
        const years = differenceInDays(date, BASE_DATE) / 365;

        return sum + amount / Math.pow(1 + rate, years);
      }, 0);

      expect(netPresentValue).toBeCloseTo(0, 8);
    });

    it('should not overstate the return of lumpy cash flows (IonQ)', () => {
      // IonQ, Inc. (USD): buy 36 @ 16.70, buy 18 @ 28.00, sell 23 @ 48.50,
      // buy 27 @ 20.00, sell 20 @ 73.00, sell 16 @ 79.88 and 22 remaining
      // shares at a current price of 29.00
      const cashFlows = [
        {
          amount: -(36 * 16.7 + 3.67),
          date: new Date('2024-10-28T00:00:00.000Z')
        },
        {
          amount: -(18 * 28.0 + 3.46),
          date: new Date('2024-11-26T00:00:00.000Z')
        },
        {
          amount: 23 * 48.5 - 4.86,
          date: new Date('2025-01-06T00:00:00.000Z')
        },
        {
          amount: -(27 * 20.0 + 3.55),
          date: new Date('2025-04-04T00:00:00.000Z')
        },
        {
          amount: 20 * 73.0 - 6.0,
          date: new Date('2025-10-06T00:00:00.000Z')
        },
        {
          amount: 16 * 79.88 - 5.54,
          date: new Date('2025-10-07T00:00:00.000Z')
        },
        {
          amount: 22 * 29.0,
          date: new Date('2026-12-12T00:00:00.000Z')
        }
      ];

      const annualizedReturn = calculateXirr({ cashFlows });

      // The IRR itself is correct: the large gains were realized early, hence
      // the high annualized rate.
      expect(annualizedReturn).toBeCloseTo(5.14, 2);

      const firstDate = cashFlows[0].date;
      const lastDate = cashFlows.at(-1).date;
      const years = differenceInDays(lastDate, firstDate) / 365;

      // Compounding the annualized rate over the whole span would report
      // ~4615%, while the actual capital return (net profit / invested
      // capital) is only ~170%.
      const reportedPeriodReturn = Math.pow(1 + annualizedReturn, years) - 1;
      expect(reportedPeriodReturn).toBeCloseTo(46.15, 1);

      const totalInvested = cashFlows
        .filter(({ amount }) => {
          return amount < 0;
        })
        .reduce((sum, { amount }) => {
          return sum - amount;
        }, 0);

      const netProfit = cashFlows.reduce((sum, { amount }) => {
        return sum + amount;
      }, 0);

      expect(netProfit / totalInvested).toBeCloseTo(1.7026, 3);
    });

    it('should not overstate the return across disjoint investment periods (RSGN.SW)', () => {
      // R&S Group (CHF), valued at the current price of 20.18.
      const CURRENT_PRICE = 20.18;

      const cashFlows = [
        // buy 52 @ 10.10
        { amount: -525.2, date: new Date('2023-12-12T23:00:00.000Z') },
        // dividend 52 @ 0.25
        { amount: 13.0, date: new Date('2024-05-29T22:00:00.000Z') },
        // sell 52 @ 14.05 (fee 3.90)
        { amount: 726.7, date: new Date('2024-08-02T07:07:03.843Z') },
        // buy 27 @ 20.10 (fee 3.41)
        { amount: -546.11, date: new Date('2026-08-25T07:18:46.678Z') },
        // buy 50 @ 18.21 (fee 3.68)
        { amount: -914.18, date: new Date('2026-09-03T07:07:59.484Z') },
        // buy 35 @ 16.91 (fee 3.44)
        { amount: -595.29, date: new Date('2026-09-15T07:23:07.567Z') },
        // 112 remaining shares at the current price
        {
          amount: 112 * CURRENT_PRICE,
          date: new Date('2026-12-12T15:38:12.985Z')
        }
      ];

      const annualizedReturn = calculateXirr({ cashFlows });

      // Option 1: annualized money-weighted rate.
      expect(annualizedReturn).toBeCloseTo(0.6194, 3);

      const firstDate = cashFlows[0].date;
      const lastDate = cashFlows.at(-1).date;
      const years = differenceInDays(lastDate, firstDate) / 365;

      // Option 2 and 3: total return from realized proceeds plus the terminal
      // value relative to the invested capital.
      const totalInvested = cashFlows
        .filter(({ amount }) => {
          return amount < 0;
        })
        .reduce((sum, { amount }) => {
          return sum - amount;
        }, 0);

      const netProfit = cashFlows.reduce((sum, { amount }) => {
        return sum + amount;
      }, 0);

      const totalReturn = netProfit / totalInvested;
      expect(totalReturn).toBeCloseTo(0.1624, 3);

      // Compounding the annualized rate over the whole span would report
      // ~324.7% although the actual total return is only ~16.2%.
      const reportedPeriodReturn = Math.pow(1 + annualizedReturn, years) - 1;
      expect(reportedPeriodReturn).toBeCloseTo(3.2469, 3);
    });

    it('should respect the day count basis', () => {
      const rate = calculateXirr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 110, date: addDays(BASE_DATE, 100) }
        ],
        dayCount: 100
      });

      expect(rate).toBeCloseTo(0.1, 10);
    });

    it('should ignore cash flows of 0', () => {
      const rate = calculateXirr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 0, date: addDays(BASE_DATE, 10) },
          { amount: 110, date: addYears(BASE_DATE, 1) }
        ]
      });

      expect(rate).toBeCloseTo(0.1, 10);
    });

    it('should return undefined if there is no solution', () => {
      expect(
        calculateXirr({
          cashFlows: [
            { amount: -100, date: BASE_DATE },
            { amount: -50, date: addYears(BASE_DATE, 1) }
          ]
        })
      ).toBeUndefined();

      expect(
        calculateXirr({
          cashFlows: [
            { amount: 50, date: BASE_DATE },
            { amount: 100, date: addYears(BASE_DATE, 1) }
          ]
        })
      ).toBeUndefined();

      expect(
        calculateXirr({
          cashFlows: [{ amount: -100, date: BASE_DATE }]
        })
      ).toBeUndefined();

      expect(calculateXirr({ cashFlows: [] })).toBeUndefined();
    });
  });

  describe('calculatePeriodIrr', () => {
    it('should return the return of the period spanned by the cash flows', () => {
      const rate = calculatePeriodIrr({
        cashFlows: [
          { amount: -100, date: BASE_DATE },
          { amount: 121, date: addYears(BASE_DATE, 2) }
        ]
      });

      expect(rate).toBeCloseTo(0.21, 10);
    });

    it('should equal a period-length xirr', () => {
      const cashFlows = [
        { amount: -100, date: BASE_DATE },
        { amount: 110, date: addDays(BASE_DATE, 100) }
      ];

      expect(calculatePeriodIrr({ cashFlows })).toBeCloseTo(
        calculateXirr({ cashFlows, dayCount: 100 })!,
        10
      );
    });

    it('should be the de-annualized xirr for the same cash flows', () => {
      const cashFlows = [
        { amount: -151.6, date: BASE_DATE },
        { amount: 84.43, date: addDays(BASE_DATE, 7) },
        { amount: 87.8, date: addDays(BASE_DATE, 10) }
      ];

      const annualizedRate = calculateXirr({ cashFlows })!;
      const periodRate = calculatePeriodIrr({ cashFlows })!;

      const days = differenceInDays(cashFlows.at(-1)!.date, cashFlows[0].date);

      expect(periodRate).toBeCloseTo(
        Math.pow(1 + annualizedRate, days / 365) - 1,
        10
      );
    });

    it('should return undefined for a zero-length period', () => {
      expect(
        calculatePeriodIrr({
          cashFlows: [
            { amount: -100, date: BASE_DATE },
            { amount: 110, date: BASE_DATE }
          ]
        })
      ).toBeUndefined();
    });

    it('should return undefined for a single cash flow', () => {
      expect(
        calculatePeriodIrr({
          cashFlows: [{ amount: -100, date: BASE_DATE }]
        })
      ).toBeUndefined();
    });
  });
});
