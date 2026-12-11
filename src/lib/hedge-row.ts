// Shared shapes for Spot + perp hedges across Earn, the hedge dialog, Overview
// and Portfolio. Types only; the data layer (src/lib/market-data.ts,
// src/lib/scanner-model.ts, src/lib/efficient-option.ts) fills them.
import type { EfficientOption } from "@/lib/efficient-option";

/**
 * standard: USDC is the margin (any market). staked: a liquid staking token
 * (JitoSOL, hSOL) is the margin and earns staking. efficient: the coin itself
 * (SOL, cbBTC, wETH, wHYPE) is the margin.
 */
export type HedgeKind = "standard" | "staked" | "efficient";

/**
 * One token Phoenix's live collateral registry accepts as margin for a perp,
 * with CoinGecko's figures for it. Native SOL has no SPL mint on Phoenix:
 * `mint` is wrapped SOL's (what Jupiter swaps and CoinGecko prices) and
 * `native` is true.
 */
export type MarginOption = EfficientOption & {
  kind: Exclude<HedgeKind, "standard">;
  /** The Phoenix perp this token backs ("SOL" for JitoSOL, hSOL and SOL; "BTC" for cbBTC…). */
  perpSymbol: string;
  native: boolean;
  /** FundFlow can build this hedge now: the feature flag is on and the token is switched on (EFFICIENT_MARGIN_TOKENS). */
  buildable: boolean;
  /** What a $1,000 Jupiter buy-and-sell of the token loses, in bps; null without a quote. */
  spotCostBps: number | null;
};

/** What a row's margin makes of it: the figures any hold's return is recomputed from (src/lib/math.ts rowReturn). */
export type HedgeRowFigures = {
  /** "USDC" for a standard hedge, else the margin token's symbol. */
  margin: string;
  kind: HedgeKind;
  /** Yearly staking on the margin token (staked hedges); null for USDC and tokens that don't stake. */
  stakingYield: number | null;
  /** Capital per $1 hedged: 2 with USDC margin (spot + the same in USDC), 1 + the haircut with a margin token. */
  capitalPerDollar: number;
  /** The row's own margin option; null for a standard hedge. */
  marginOption: MarginOption | null;
  /** Every margin token Phoenix's registry takes for this market's perp (USDC is implied), the default first. */
  marginOptions: MarginOption[];
};
