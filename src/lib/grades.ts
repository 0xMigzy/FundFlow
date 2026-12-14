// Risk grades: four checks, the grade is how many pass (design methodology).
// Every threshold is a named constant; /methodology shows them.
import { formatCompactUsd, formatDays, formatPercent, fundingAprFromHourlyRate, positiveShare, standardDeviation } from "@/lib/math";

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
/** The four market checks, then the CoinGecko checks (src/lib/hedge-checks.ts) on Spot + perp hedges, then Scan's route checks (funding flipped, stale data). */
export type GradeCheck = "steady" | "liquidity" | "breakEven" | "flags" | "lasting" | "exitLiquidity" | "basis" | "peg" | "flipped" | "stale";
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
  /**
   * What is graded: a market's funding (Earn, the default), or a Scan route,
   * whose history is the hourly spread (short − long) and whose depth is its
   * thinner leg's. Only the wording of the reasons changes.
   */
  subject?: "funding" | "route";
};

/** Grade is null while history is still building; failed lists every check that failed so far. */
export type GradeResult = { grade: Grade | null; failed: FailedCheck[] };

function steady(history: readonly number[], route: boolean): FailedCheck | null {
  const paid = positiveShare(history) ?? 0;
  const swing = standardDeviation(history.map(fundingAprFromHourlyRate)) ?? 0;
  const problems: string[] = [];
  if (paid < STEADY_MIN_POSITIVE_SHARE) {
    const share = formatPercent(paid, { decimals: 0 });
    const needs = formatPercent(STEADY_MIN_POSITIVE_SHARE, { decimals: 0 });
    problems.push(
      route
        ? `The spread favoured this direction in ${share} of hours over the last 7 days (needs ${needs}).`
        : `Shorts were paid in ${share} of hours over the last 7 days (needs ${needs}).`
    );
  }
  if (swing > STEADY_MAX_APR_STDDEV) {
    problems.push(
      `${route ? "The spread" : "Funding"} swings by ${formatPercent(swing, { decimals: 0 })} APR (limit ${formatPercent(STEADY_MAX_APR_STDDEV, { decimals: 0 })}).`
    );
  }
  return problems.length ? { check: "steady", reason: problems.join(" ") } : null;
}

function liquidity(input: GradeInput, route: boolean): FailedCheck | null {
  const problems: string[] = [];
  const leg = route ? " on the thinner leg" : "";
  if (input.openInterestUsd < LIQUIDITY_MIN_OPEN_INTEREST_USD) {
    problems.push(`Open interest ${formatCompactUsd(input.openInterestUsd)}${leg} (needs ${formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)}).`);
  }
  if (input.volume24hUsd < LIQUIDITY_MIN_VOLUME_24H_USD) {
    problems.push(`24h volume ${formatCompactUsd(input.volume24hUsd)}${leg} (needs ${formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)}).`);
  }
  if (input.spreadPercent !== null && input.spreadPercent > LIQUIDITY_MAX_SPREAD_PERCENT) {
    problems.push(
      `${route ? "Bid-ask spread" : "Spread"} ${formatPercent(input.spreadPercent / 100, { decimals: 2 })}${route ? " on the wider leg" : ""} (limit ${formatPercent(LIQUIDITY_MAX_SPREAD_PERCENT / 100, { decimals: 2 })}).`
    );
  }
  return problems.length ? { check: "liquidity", reason: problems.join(" ") } : null;
}

function breakEven(days: number | null, route: boolean): FailedCheck | null {
  if (days === null) return { check: "breakEven", reason: `${route ? "The spread" : "Funding"} doesn't pay the fees back.` };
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
  const route = input.subject === "route";
  const failed = [
    input.history ? steady(input.history, route) : null,
    liquidity(input, route),
    breakEven(input.breakEvenDays, route),
    flags(input),
    ...(input.coingeckoFailed ?? []),
  ].filter((f): f is FailedCheck => f !== null);
  if (!input.history) return { grade: null, failed };
  return { grade: failed.length === 0 ? "A" : failed.length === 1 ? "B" : "C", failed };
}
