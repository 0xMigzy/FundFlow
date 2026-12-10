// Risk grades: four checks, the grade is how many pass (design methodology).
// Every threshold is a named constant; /methodology shows them.
import {
  alignedSpreads,
  formatCompactUsd,
  formatDays,
  formatInteger,
  formatPercent,
  fundingAprFromHourlyRate,
  positiveShare,
  standardDeviation,
} from "@/lib/math";

/** Hours of funding history a grade looks at (7 days). */
export const STEADY_HISTORY_HOURS = 168;
/** Shorts must have been paid in at least this share of those hours. */
export const STEADY_MIN_POSITIVE_SHARE = 0.9;
/** Hour-to-hour funding, as APR, may vary by at most this standard deviation (0.2 = 20 points). */
export const STEADY_MAX_APR_STDDEV = 0.2;

export const LIQUIDITY_MIN_OPEN_INTEREST_USD = 100_000;
export const LIQUIDITY_MIN_VOLUME_24H_USD = 100_000;
/** Widest bid-ask spread allowed, in percent; only checked where the venue reports a spread. */
export const LIQUIDITY_MAX_SPREAD_PERCENT = 0.1;

/** Fees must be earned back within this many days. */
export const BREAK_EVEN_MAX_DAYS = 5;

export type Grade = "A" | "B" | "C";
/** The four market checks, then the CoinGecko checks (src/lib/hedge-checks.ts) on Spot + perp hedges. */
export type GradeCheck = "steady" | "liquidity" | "breakEven" | "flags" | "lasting" | "exitLiquidity" | "basis" | "peg";
export type FailedCheck = { check: GradeCheck; reason: string };

export const GRADE_LABEL: Record<Grade, string> = { A: "Low risk", B: "Medium risk", C: "Higher risk" };

export type GradeInput = {
  /** Hourly funding (fraction per hour) for the last 168 hours; null until 7 days of history exist. */
  history: readonly number[] | null;
  openInterestUsd: number;
  volume24hUsd: number;
  spreadPercent: number | null;
  /** Days until funding pays the fees back; null when it never does. */
  breakEvenDays: number | null;
  /** True or false for stocks and ETFs; null where market hours don't apply. */
  marketClosed: boolean | null;
  /** Failed CoinGecko checks, counted like the others. */
  coingeckoFailed?: readonly FailedCheck[];
};

/** Grade is null while history is still building; failed lists every check that failed so far. */
export type GradeResult = { grade: Grade | null; failed: FailedCheck[] };

function steady(history: readonly number[]): FailedCheck | null {
  const paid = positiveShare(history) ?? 0;
  const swing = standardDeviation(history.map(fundingAprFromHourlyRate)) ?? 0;
  const problems: string[] = [];
  if (paid < STEADY_MIN_POSITIVE_SHARE) {
    problems.push(
      `Shorts were paid in ${formatPercent(paid, { decimals: 0 })} of the last 7 days (needs ${formatPercent(STEADY_MIN_POSITIVE_SHARE, { decimals: 0 })}).`
    );
  }
  if (swing > STEADY_MAX_APR_STDDEV) {
    problems.push(
      `Funding swings by ${formatPercent(swing, { decimals: 0 })} APR (limit ${formatPercent(STEADY_MAX_APR_STDDEV, { decimals: 0 })}).`
    );
  }
  return problems.length ? { check: "steady", reason: problems.join(" ") } : null;
}

function liquidity(input: GradeInput): FailedCheck | null {
  const problems: string[] = [];
  if (input.openInterestUsd < LIQUIDITY_MIN_OPEN_INTEREST_USD) {
    problems.push(`Open interest ${formatCompactUsd(input.openInterestUsd)} (needs ${formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)}).`);
  }
  if (input.volume24hUsd < LIQUIDITY_MIN_VOLUME_24H_USD) {
    problems.push(`24h volume ${formatCompactUsd(input.volume24hUsd)} (needs ${formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)}).`);
  }
  if (input.spreadPercent !== null && input.spreadPercent > LIQUIDITY_MAX_SPREAD_PERCENT) {
    problems.push(
      `Spread ${formatPercent(input.spreadPercent / 100, { decimals: 2 })} (limit ${formatPercent(LIQUIDITY_MAX_SPREAD_PERCENT / 100, { decimals: 2 })}).`
    );
  }
  return problems.length ? { check: "liquidity", reason: problems.join(" ") } : null;
}

function breakEven(days: number | null): FailedCheck | null {
  if (days === null) return { check: "breakEven", reason: "Funding doesn't pay the fees back." };
  if (days <= BREAK_EVEN_MAX_DAYS) return null;
  return {
    check: "breakEven",
    reason: `Fees take ${formatDays(days)} to pay back (limit ${formatDays(BREAK_EVEN_MAX_DAYS)}).`,
  };
}

/** Warning flags that make a hedge riskier: today, a closed US stock market. */
function flags(input: GradeInput): FailedCheck | null {
  return input.marketClosed ? { check: "flags", reason: "US market closed." } : null;
}

export function gradeMarket(input: GradeInput): GradeResult {
  const failed = [
    input.history ? steady(input.history) : null,
    liquidity(input),
    breakEven(input.breakEvenDays),
    flags(input),
    ...(input.coingeckoFailed ?? []),
  ].filter((f): f is FailedCheck => f !== null);
  if (!input.history) return { grade: null, failed };
  return { grade: failed.length === 0 ? "A" : failed.length === 1 ? "B" : "C", failed };
}

// ---------------------------------------------------------------------------
// Perp + perp pairs

/** Hours of aligned history a pair needs before it gets a grade at all. */
export const PAIR_MIN_GRADE_HOURS = 24;
/** Hours of aligned history an A needs: never an A on under 3 days. */
export const PAIR_A_MIN_HOURS = 72;

/**
 * The spread's last (up to) 7 days, hour by hour where both legs have a rate:
 * `hours` recorded out of the `spanHours` from the first such hour to now.
 * Missing hours are left out, never filled in.
 */
export type PairHistory = { hours: number; spanHours: number; positiveShare: number; aprStdDev: number };

/**
 * Hourly spread statistics for a pair from each leg's 168 hourly rates
 * (fractions per hour, aligned by hour, null where missing); null when no hour
 * has both.
 */
export function pairHistory(short: readonly (number | null)[], long: readonly (number | null)[]): PairHistory | null {
  const spreads = alignedSpreads(short, long);
  if (spreads.length === 0) return null;
  const length = Math.min(short.length, long.length);
  const first = Array.from({ length }, (_, i) => i).find((i) => short[i] != null && long[i] != null) ?? 0;
  return {
    hours: spreads.length,
    spanHours: length - first,
    positiveShare: positiveShare(spreads) ?? 0,
    aprStdDev: standardDeviation(spreads.map(fundingAprFromHourlyRate)) ?? 0,
  };
}

export type PairLegLiquidity = { role: "Short" | "Long"; openInterestUsd: number; volume24hUsd: number; spreadPercent: number | null };

export type PairGradeInput = {
  history: PairHistory | null;
  legs: readonly PairLegLiquidity[];
  breakEvenDays: number | null;
  marketClosed: boolean | null;
};

/** A pair's grade; `hours` recorded of `spanHours` is the aligned history it was graded on, `capped` when an A was held to B for want of 72 hours. */
export type PairGrade = GradeResult & { hours: number; spanHours: number; capped: boolean };

function steadySpread(h: PairHistory): FailedCheck | null {
  const problems: string[] = [];
  if (h.positiveShare < STEADY_MIN_POSITIVE_SHARE) {
    problems.push(
      `The spread paid in ${formatPercent(h.positiveShare, { decimals: 0 })} of ${h.hours} recorded hours (needs ${formatPercent(STEADY_MIN_POSITIVE_SHARE, { decimals: 0 })}).`
    );
  }
  if (h.aprStdDev > STEADY_MAX_APR_STDDEV) {
    problems.push(
      `The spread swings by ${formatPercent(h.aprStdDev, { decimals: 0 })} APR (limit ${formatPercent(STEADY_MAX_APR_STDDEV, { decimals: 0 })}).`
    );
  }
  return problems.length ? { check: "steady", reason: problems.join(" ") } : null;
}

/**
 * The four checks for a pair: a steady spread over its aligned history, both
 * legs liquid, fees paid back quickly, no warning flags. No grade under 24
 * hours of history; never an A under 72.
 */
export function gradePair(input: PairGradeInput): PairGrade {
  const legProblems = input.legs.flatMap((leg) => {
    const f = liquidity({ ...leg, history: null, breakEvenDays: null, marketClosed: null });
    return f ? [`${leg.role} leg: ${f.reason}`] : [];
  });
  const history = input.history && input.history.hours >= PAIR_MIN_GRADE_HOURS ? input.history : null;
  const failed = [
    history ? steadySpread(history) : null,
    legProblems.length ? { check: "liquidity" as const, reason: legProblems.join(" ") } : null,
    breakEven(input.breakEvenDays),
    flags({ marketClosed: input.marketClosed, history: null, openInterestUsd: 0, volume24hUsd: 0, spreadPercent: null, breakEvenDays: null }),
  ].filter((f): f is FailedCheck => f !== null);
  const hours = input.history?.hours ?? 0;
  const spanHours = input.history?.spanHours ?? 0;
  if (!history) return { grade: null, failed, hours, spanHours, capped: false };
  const graded: Grade = failed.length === 0 ? "A" : failed.length === 1 ? "B" : "C";
  const capped = graded === "A" && hours < PAIR_A_MIN_HOURS;
  return { grade: capped ? "B" : graded, failed, hours, spanHours, capped };
}

/**
 * "Grade from 12 of 46 hours recorded" while a pair has under 7 days of
 * recorded hours, gaps included in the count; null once it has all 168, and
 * before it is graded at all.
 */
export function gradeDataNote(hours: number, spanHours: number, capped: boolean): string | null {
  if (hours >= STEADY_HISTORY_HOURS || hours < PAIR_MIN_GRADE_HOURS) return null;
  const note = `Grade from ${formatInteger(hours)} of ${formatInteger(Math.max(hours, spanHours))} hours recorded`;
  return capped ? `${note}; an A needs ${formatInteger(PAIR_A_MIN_HOURS)}.` : `${note}.`;
}

/** Why a pair has no grade yet, with the hours recorded so far out of the hours since the first one. */
export function pairBuildingNote(hours: number, spanHours: number): string {
  const head = `A pair gets a grade after ${formatInteger(PAIR_MIN_GRADE_HOURS)} recorded hours on both venues`;
  return hours > 0 ? `${head}; ${formatInteger(hours)} of ${formatInteger(Math.max(hours, spanHours))} hours recorded so far.` : `${head}; none recorded yet.`;
}
