import { differenceInDays } from 'date-fns';

export interface XirrCashFlow {
  amount: number;
  date: Date;
}

const DAYS_PER_YEAR = 365;
const MAX_ITERATIONS = 200;
const MIN_LOG_FACTOR = Math.log(1e-6);
const MAX_LOG_FACTOR = Math.log(1e12);
const LOG_FACTOR_STEP = Math.log(2);
const TOLERANCE = 1e-14;

type SeekZeroNetPresentValueRateResult =
  | {
      rate: number;
    }
  | {
      lowerLogFactor: number;
      upperLogFactor: number;
      netPresentValueAtLowerLogFactor: number;
    };

function getSortedCashFlows(cashFlows: XirrCashFlow[]): XirrCashFlow[] {
  return [...cashFlows]
    .filter(({ amount }) => {
      return amount !== 0;
    })
    .sort((a, b) => {
      return a.date.getTime() - b.date.getTime();
    });
}

function seekZeroNetPresentValueRate({
  getNetPresentValue,
  netPresentValueAtZero
}: {
  getNetPresentValue: (logFactor: number) => number;
  netPresentValueAtZero: number;
}): SeekZeroNetPresentValueRateResult | undefined {
  const evaluateCandidate = ({
    candidate,
    previousLogFactor,
    previousNetPresentValue,
    useCandidateAsLowerBound
  }: {
    candidate: number;
    previousLogFactor: number;
    previousNetPresentValue: number;
    useCandidateAsLowerBound: boolean;
  }) => {
    const netPresentValue = getNetPresentValue(candidate);

    if (netPresentValue === 0) {
      return { nextLogFactor: candidate, nextNetPresentValue: netPresentValue };
    }

    const hasBracket = previousNetPresentValue * netPresentValue < 0;

    if (!hasBracket) {
      return { nextLogFactor: candidate, nextNetPresentValue: netPresentValue };
    }

    return {
      nextLogFactor: candidate,
      nextNetPresentValue: netPresentValue,
      bracket: useCandidateAsLowerBound
        ? {
            lowerLogFactor: candidate,
            upperLogFactor: previousLogFactor,
            netPresentValueAtLowerLogFactor: netPresentValue
          }
        : {
            lowerLogFactor: previousLogFactor,
            upperLogFactor: candidate,
            netPresentValueAtLowerLogFactor: previousNetPresentValue
          }
    };
  };

  let upwardLogFactor = 0;
  let netPresentValueAtUpwardLogFactor = netPresentValueAtZero;
  let downwardLogFactor = 0;
  let netPresentValueAtDownwardLogFactor = netPresentValueAtZero;

  const maxSteps = Math.ceil(MAX_LOG_FACTOR / LOG_FACTOR_STEP);

  for (let step = 1; step <= maxSteps; step += 1) {
    const upwardCandidate = step * LOG_FACTOR_STEP;

    if (upwardCandidate <= MAX_LOG_FACTOR) {
      const { bracket, nextLogFactor, nextNetPresentValue } = evaluateCandidate(
        {
          candidate: upwardCandidate,
          previousLogFactor: upwardLogFactor,
          previousNetPresentValue: netPresentValueAtUpwardLogFactor,
          useCandidateAsLowerBound: false
        }
      );

      if (nextNetPresentValue === 0) {
        return { rate: Math.exp(nextLogFactor) - 1 };
      }

      if (bracket) {
        return bracket;
      }

      upwardLogFactor = nextLogFactor;
      netPresentValueAtUpwardLogFactor = nextNetPresentValue;
    }

    const downwardCandidate = -step * LOG_FACTOR_STEP;

    if (downwardCandidate >= MIN_LOG_FACTOR) {
      const { bracket, nextLogFactor, nextNetPresentValue } = evaluateCandidate(
        {
          candidate: downwardCandidate,
          previousLogFactor: downwardLogFactor,
          previousNetPresentValue: netPresentValueAtDownwardLogFactor,
          useCandidateAsLowerBound: true
        }
      );

      if (nextNetPresentValue === 0) {
        return { rate: Math.exp(nextLogFactor) - 1 };
      }

      if (bracket) {
        return bracket;
      }

      downwardLogFactor = nextLogFactor;
      netPresentValueAtDownwardLogFactor = nextNetPresentValue;
    }
  }

  return undefined;
}

export function calculateXirr({
  cashFlows,
  dayCount = DAYS_PER_YEAR
}: {
  cashFlows: XirrCashFlow[];
  dayCount?: number;
}): number | undefined {
  const sortedCashFlows = getSortedCashFlows(cashFlows);

  const hasPositiveCashFlow = sortedCashFlows.some(({ amount }) => {
    return amount > 0;
  });
  const hasNegativeCashFlow = sortedCashFlows.some(({ amount }) => {
    return amount < 0;
  });

  if (
    sortedCashFlows.length < 2 ||
    !hasPositiveCashFlow ||
    !hasNegativeCashFlow
  ) {
    return undefined;
  }

  const baseDate = sortedCashFlows[0].date;

  const discountedCashFlows = sortedCashFlows.map(({ amount, date }) => {
    return { amount, years: differenceInDays(date, baseDate) / dayCount };
  });

  const getNetPresentValue = (logFactor: number) => {
    const factor = Math.exp(logFactor);

    let netPresentValue = 0;

    for (const { amount, years } of discountedCashFlows) {
      netPresentValue += amount / Math.pow(factor, years);
    }

    return netPresentValue;
  };

  const netPresentValueAtZero = getNetPresentValue(0);

  if (netPresentValueAtZero === 0) {
    return 0;
  }

  const bracketSearchResult = seekZeroNetPresentValueRate({
    getNetPresentValue,
    netPresentValueAtZero
  });

  if (!bracketSearchResult) {
    return undefined;
  }

  if ('rate' in bracketSearchResult) {
    return bracketSearchResult.rate;
  }

  let { lowerLogFactor, upperLogFactor, netPresentValueAtLowerLogFactor } =
    bracketSearchResult;

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    if (upperLogFactor - lowerLogFactor < TOLERANCE) {
      break;
    }

    const middleLogFactor = (lowerLogFactor + upperLogFactor) / 2;
    const netPresentValue = getNetPresentValue(middleLogFactor);

    if (netPresentValue === 0) {
      return Math.exp(middleLogFactor) - 1;
    }

    if (netPresentValueAtLowerLogFactor * netPresentValue < 0) {
      upperLogFactor = middleLogFactor;
    } else {
      lowerLogFactor = middleLogFactor;
      netPresentValueAtLowerLogFactor = netPresentValue;
    }
  }

  return Math.exp((lowerLogFactor + upperLogFactor) / 2) - 1;
}

/**
 * Calculates the money-weighted return over the period spanned by the cash
 * flows (non-annualized). The last cash flow exponent is exactly 1, hence the
 * result describes the return of the whole period instead of a yearly rate.
 */
export function calculatePeriodIrr({
  cashFlows
}: {
  cashFlows: XirrCashFlow[];
}): number | undefined {
  const sortedCashFlows = getSortedCashFlows(cashFlows);

  if (sortedCashFlows.length < 2) {
    return undefined;
  }

  const dayCount = differenceInDays(
    sortedCashFlows.at(-1)!.date,
    sortedCashFlows[0].date
  );

  if (dayCount <= 0) {
    return undefined;
  }

  return calculateXirr({ cashFlows: sortedCashFlows, dayCount });
}
