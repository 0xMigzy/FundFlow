// CoinGecko checks on a Spot + perp hedge, shown in the preview and counted
// in its grade. Each one reads CoinGecko data (cached 10 minutes) and never
// blocks a hedge: a failed check warns before you sign. Pure; the inputs are
// loaded in src/lib/market-data.ts.
import type { Benchmark } from "@/lib/benchmark";
import type { FailedCheck } from "@/lib/grades";
import {
  basisFundingDays,
  formatCompactUsd,
  formatDecimalDays,
  formatInteger,
  formatPercent,
  fundingRatio,
  priceDifference,
  shareOf,
} from "@/lib/math";

/** Phoenix within ±50% of the market median: the rate is market-wide. */
export const LASTING_BAND = 0.5;
/** Phoenix above twice the median: the rate is Phoenix's alone. */
export const PHOENIX_ONLY_RATIO = 2;
/** Exit liquidity under this (top Solana pools' reserves) is thin. */
export const MIN_EXIT_LIQUIDITY_USD = 250_000;
/** A hedge larger than this share of exit liquidity is thin. */
export const MAX_EXIT_LIQUIDITY_SHARE = 0.01;
/** An entry basis worth more than this many days of funding is flagged. */
export const MAX_BASIS_DAYS = 2;
/** A tokenised stock this far from the RWA's price is off its peg. */
export const MAX_PEG_GAP = 0.01;

export type LastingVerdict = "marketWide" | "phoenixOnly" | "aboveMarket" | "belowMarket";

export const LASTING_LABEL: Record<LastingVerdict, string> = {
  marketWide: "Market-wide · likely to last",
  phoenixOnly: "Phoenix only · may fade fast",
  aboveMarket: "Above most venues",
  belowMarket: "Below most venues",
};

/** What the checks read, per coin; null where CoinGecko had no answer. */
export type CheckInputs = {
  median: Benchmark | null;
  /** Sum of reserve_in_usd of the spot token's top Solana pools. */
  liquidityUsd: number | null;
  /** Phoenix's mark price and CoinGecko's price of the spot token. */
  markUsd: number | null;
  spotUsd: number | null;
  /** Tokenised stocks: CoinGecko's price of the RWA (its tokenized market), to compare with spotUsd. */
  rwaUsd: number | null;
};

export const NO_CHECK_INPUTS: CheckInputs = { median: null, liquidityUsd: null, markUsd: null, spotUsd: null, rwaUsd: null };

export type HedgeChecks = {
  lasting: { verdict: LastingVerdict; medianApr: number; venues: number } | null;
  exitLiquidity: { liquidityUsd: number; share: number; thin: boolean } | null;
  /** (mark − spot) ÷ spot; a short above spot gains the gap as they converge, below spot loses it. */
  basis: { basis: number; days: number | null; flagged: boolean } | null;
  /** A tokenised stock vs the stock, or (`margin` set) a margin token vs its underlying. */
  peg: { gap: number; flagged: boolean; margin?: { symbol: string; limit: number } } | null;
};

/** A margin token's peg, worked out with its option (src/lib/efficient-option.ts), counted as the hedge's peg check. */
export type MarginPeg = { symbol: string; limit: number; gap: number; flagged: boolean };

export function lastingVerdict(apr: number, medianApr: number): LastingVerdict {
  const ratio = fundingRatio(apr, medianApr);
  // The market doesn't pay shorts at all: whatever Phoenix pays is its own.
  if (ratio === null) return apr > 0 ? "phoenixOnly" : "marketWide";
  if (Math.abs(ratio - 1) <= LASTING_BAND) return "marketWide";
  if (ratio > PHOENIX_ONLY_RATIO) return "phoenixOnly";
  return ratio > 1 ? "aboveMarket" : "belowMarket";
}

export function hedgeChecks(
  input: CheckInputs & { apr: number; hourlyRate: number; amountUsd: number; tokenised: boolean; marginPeg?: MarginPeg | null }
): HedgeChecks {
  const { median, liquidityUsd, markUsd, spotUsd, rwaUsd } = input;
  const share = liquidityUsd === null ? null : shareOf(input.amountUsd, liquidityUsd);
  const basis = markUsd !== null && spotUsd !== null && spotUsd > 0 ? priceDifference(markUsd, spotUsd) : null;
  const days = basis === null ? null : basisFundingDays(basis, input.hourlyRate);
  const gap = input.tokenised && spotUsd !== null && rwaUsd !== null && rwaUsd > 0 ? priceDifference(spotUsd, rwaUsd) : null;
  return {
    lasting: median ? { verdict: lastingVerdict(input.apr, median.medianApr), ...median } : null,
    exitLiquidity:
      liquidityUsd === null
        ? null
        : { liquidityUsd, share: share ?? Infinity, thin: liquidityUsd < MIN_EXIT_LIQUIDITY_USD || (share ?? Infinity) > MAX_EXIT_LIQUIDITY_SHARE },
    // Only a basis against you costs money at exit: the short below spot.
    basis: basis === null ? null : { basis, days, flagged: basis < 0 && (days === null || days > MAX_BASIS_DAYS) },
    peg: input.marginPeg
      ? { gap: input.marginPeg.gap, flagged: input.marginPeg.flagged, margin: { symbol: input.marginPeg.symbol, limit: input.marginPeg.limit } }
      : gap === null
        ? null
        : { gap, flagged: Math.abs(gap) > MAX_PEG_GAP },
  };
}

const VIA = " (via CoinGecko)";

/** "Market median 12.4% APR across 9 venues": the tooltip of the Will it last tag. */
export function medianText(c: { medianApr: number; venues: number }): string {
  return `Market median ${formatPercent(c.medianApr)} APR across ${formatInteger(c.venues)} venues`;
}

/** "Entry basis −0.4% ≈ 3.1 days of funding". */
export function basisText(b: NonNullable<HedgeChecks["basis"]>): string {
  const pct = formatPercent(b.basis, { signed: true, decimals: 2 });
  return b.days === null ? `Entry basis ${pct}` : `Entry basis ${pct} ≈ ${formatDecimalDays(b.days)} of funding`;
}

/** The checks that failed, as grade checks with plain reasons. */
export function failedChecks(c: HedgeChecks): FailedCheck[] {
  const failed: FailedCheck[] = [];
  if (c.lasting?.verdict === "phoenixOnly") {
    failed.push({ check: "lasting", reason: `Phoenix only: pays over ${formatInteger(PHOENIX_ONLY_RATIO)}× the ${medianText(c.lasting)}${VIA}.` });
  }
  if (c.exitLiquidity?.thin) {
    const { liquidityUsd, share } = c.exitLiquidity;
    failed.push({
      check: "exitLiquidity",
      reason:
        liquidityUsd < MIN_EXIT_LIQUIDITY_USD
          ? `Thin exit liquidity: ${formatCompactUsd(liquidityUsd)} in the top Solana pools (needs ${formatCompactUsd(MIN_EXIT_LIQUIDITY_USD)})${VIA}.`
          : `Thin exit liquidity: the hedge is ${formatPercent(share, { decimals: 1 })} of ${formatCompactUsd(liquidityUsd)} in the top Solana pools (limit ${formatPercent(MAX_EXIT_LIQUIDITY_SHARE, { decimals: 0 })})${VIA}.`,
    });
  }
  if (c.basis?.flagged) {
    failed.push({ check: "basis", reason: `${basisText(c.basis)}: the short starts below spot (limit ${formatDecimalDays(MAX_BASIS_DAYS)})${VIA}.` });
  }
  if (c.peg?.flagged) {
    const { gap, margin } = c.peg;
    failed.push({
      check: "peg",
      reason: margin
        ? `Peg gap ${formatPercent(gap, { signed: true, decimals: 2 })} between ${margin.symbol} and its underlying (limit ${formatPercent(margin.limit, { decimals: 1 })})${VIA}.`
        : `Peg gap ${formatPercent(gap, { signed: true, decimals: 1 })} between the token and the stock (limit ${formatPercent(MAX_PEG_GAP, { decimals: 0 })})${VIA}.`,
    });
  }
  return failed;
}

/** The facts a grade is explained with: "funding paid 6 of 7 days, exit liquidity $2.1M, peg gap 0.3%". */
export function checkFacts(c: HedgeChecks, paid: { paid: number; days: number } | null): string[] {
  const facts: string[] = [];
  if (paid && paid.days > 0) facts.push(`funding paid ${formatInteger(paid.paid)} of ${formatInteger(paid.days)} days`);
  if (c.lasting) facts.push(c.lasting.verdict === "phoenixOnly" ? "Phoenix only" : c.lasting.verdict === "marketWide" ? "market-wide" : LASTING_LABEL[c.lasting.verdict].toLowerCase());
  if (c.exitLiquidity) facts.push(`exit liquidity ${formatCompactUsd(c.exitLiquidity.liquidityUsd)}`);
  if (c.basis) facts.push(`entry basis ${formatPercent(c.basis.basis, { signed: true, decimals: 2 })}`);
  if (c.peg) facts.push(`peg gap ${formatPercent(Math.abs(c.peg.gap), { decimals: 1 })}`);
  return facts;
}
