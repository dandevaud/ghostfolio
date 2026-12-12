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

export function calculateXirr({
  cashFlows,
  dayCount = DAYS_PER_YEAR
}: {
  cashFlows: XirrCashFlow[];
  dayCount?: number;
}): number | undefined {
  const sortedCashFlows = [...cashFlows]
    .filter(({ amount }) => {
      return amount !== 0;
    })
    .sort((a, b) => {
      return a.date.getTime() - b.date.getTime();
    });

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

  let lowerLogFactor = 0;
  let upperLogFactor = 0;
  let netPresentValueAtLowerLogFactor = 0;
  let hasBracket = false;

  let upwardLogFactor = 0;
  let netPresentValueAtUpwardLogFactor = netPresentValueAtZero;
  let downwardLogFactor = 0;
  let netPresentValueAtDownwardLogFactor = netPresentValueAtZero;

  const maxSteps = Math.ceil(MAX_LOG_FACTOR / LOG_FACTOR_STEP);

  for (let step = 1; !hasBracket && step <= maxSteps; step += 1) {
    const upwardCandidate = step * LOG_FACTOR_STEP;

    if (upwardCandidate <= MAX_LOG_FACTOR) {
      const netPresentValue = getNetPresentValue(upwardCandidate);

      if (netPresentValue === 0) {
        return Math.exp(upwardCandidate) - 1;
      }

      if (netPresentValueAtUpwardLogFactor * netPresentValue < 0) {
        lowerLogFactor = upwardLogFactor;
        upperLogFactor = upwardCandidate;
        netPresentValueAtLowerLogFactor = netPresentValueAtUpwardLogFactor;
        hasBracket = true;
      }

      upwardLogFactor = upwardCandidate;
      netPresentValueAtUpwardLogFactor = netPresentValue;
    }

    const downwardCandidate = -step * LOG_FACTOR_STEP;

    if (!hasBracket && downwardCandidate >= MIN_LOG_FACTOR) {
      const netPresentValue = getNetPresentValue(downwardCandidate);

      if (netPresentValue === 0) {
        return Math.exp(downwardCandidate) - 1;
      }

      if (netPresentValueAtDownwardLogFactor * netPresentValue < 0) {
        lowerLogFactor = downwardCandidate;
        upperLogFactor = downwardLogFactor;
        netPresentValueAtLowerLogFactor = netPresentValue;
        hasBracket = true;
      }

      downwardLogFactor = downwardCandidate;
      netPresentValueAtDownwardLogFactor = netPresentValue;
    }
  }

  if (!hasBracket) {
    return undefined;
  }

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
