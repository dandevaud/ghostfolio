import { addDays, addYears, differenceInDays } from 'date-fns';

import { calculateXirr } from './xirr.helper';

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
});
