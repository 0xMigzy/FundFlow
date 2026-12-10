// Shared shapes for Spot + perp hedges across the scanner, the hedge dialog,
// Discover and Portfolio. Types only; the data layer (src/lib/market-data.ts,
// src/lib/scanner-model.ts, src/lib/efficient-option.ts) fills them.
import type { EfficientOption } from "@/lib/efficient-option";

/**
 * standard: USDC is the margin (any market). staked: a liquid staking token
 * (JitoSOL, hSOL) is the margin and earns staking. efficient: the coin itself
 * (SOL, cbBTC, wETH, wHYPE) is the margin.
 */
export type HedgeKind = "standard" | "staked" | "efficient";

export const HEDGE_KIND_LABEL: Record<HedgeKind, string> = {
  standard: "Standard hedge",
  staked: "Staked hedge",
  efficient: "Efficient hedge",
};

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

/** The figures every hedge row (standard or with a margin token) shows, per $1,000 of hedge. */
export type HedgeRowFigures = {
  /** "USDC" for a standard hedge, else the margin token's symbol. */
  margin: string;
  kind: HedgeKind;
  /** Yearly staking on the margin token (staked hedges); null otherwise. */
  stakingYield: number | null;
  /** Capital a $1,000 hedge ties up: $2,000 standard, $1,000 + haircut top-up with a margin token. */
  capitalPer1000Usd: number;
  /** The row's own margin option; null for a standard hedge. */
  marginOption: MarginOption | null;
  /** Every margin the hedge dialog offers on this market (USDC is implied), default first. */
  marginOptions: MarginOption[];
};
