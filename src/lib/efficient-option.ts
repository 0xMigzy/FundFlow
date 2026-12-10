// What a hedge with a margin token offers (Phoenix margin other than USDC),
// and how it compares with the standard one. Pure and safe in the browser:
// src/lib/market-data.ts loads the inputs (Phoenix's live collateral registry,
// the stake pools, CoinGecko, Jupiter).
import type { HedgeKind, MarginOption } from "@/lib/hedge-row";
import { MAX_EXIT_LIQUIDITY_SHARE, MIN_EXIT_LIQUIDITY_USD } from "@/lib/hedge-checks";
import {
  bpsOfUsd,
  efficientCapitalUsd,
  fundingOverDaysUsd,
  haircutTopUpUsd,
  pegGap,
  returnOnCapital,
  shareOf,
  stakingOverDaysUsd,
  stakingYield,
  standardCapitalUsd,
} from "@/lib/math";
import type { Market } from "@/lib/discover-model";
import type { MarginAsset } from "@/lib/phoenix-collateral";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "@/lib/spot-quotes";
import { SPOT_PERP_VENUE_ID } from "@/lib/venues";

/**
 * SPL stake pool account per liquid staking token: its exchange rate to SOL
 * (src/lib/stake-pool.ts). A margin token with a stake pool makes a staked
 * hedge. hSOL (Helius) runs on Sanctum's SPL stake pool program
 * (SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY), same 611-byte layout: the
 * pool's pool_mint is hSOL's mint, and hSOL's mint authority is the pool's
 * withdraw authority PDA (checked on-chain, 10 Dec 2026).
 */
export const STAKE_POOLS: Record<string, string> = {
  JitoSOL: "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb",
  hSOL: "3wK2g8ZdzAH8FJ7PKr2RcvGh7V9VYson5hrVsJM5Lmws",
};

/** The kind of hedge a margin makes: USDC standard, a liquid staking token staked, any other token efficient. */
export function marginKind(margin: string): HedgeKind {
  if (margin.toUpperCase() === "USDC") return "standard";
  return STAKE_POOLS[margin] ? "staked" : "efficient";
}

/** A margin token this far from its underlying (× exchange rate for LSTs) is off its peg. */
export const MAX_MARGIN_PEG_GAP = 0.005;
/** Days of price history the staking yield is measured over. */
export const STAKING_YIELD_DAYS = 30;

export type EfficientOption = {
  margin: string;
  mint: string;
  decimals: number;
  /** Haircut on the token as margin, in bps: the USDC top-up is this share of the spot. */
  discountBps: number;
  /** Units still free under Phoenix's global cap; the per-trader cap is checked when the hedge is built. */
  globalHeadroomUnits: string;
  /** LST → underlying exchange rate from the stake pool; null for wrapped tokens. */
  exchangeRate: number | null;
  /** Yearly staking yield over the last 30 days, from CoinGecko prices; null for tokens that don't stake. */
  stakingYield: number | null;
  /** Margin token vs underlying (× exchange rate), via CoinGecko. */
  peg: { gap: number; flagged: boolean } | null;
  /** Top Solana pools' reserves for the margin token, via CoinGecko. */
  exitLiquidityUsd: number | null;
};

/** 30-day staking yield from two price histories (oldest first): the token's price ratio to its underlying, first day vs last. */
export function stakingYieldFromHistory(token: readonly [number, number][], underlying: readonly [number, number][]): number | null {
  if (token.length < 2 || underlying.length < 2) return null;
  const [t0, tN] = [token[0], token[token.length - 1]];
  const [u0, uN] = [underlying[0], underlying[underlying.length - 1]];
  const days = (tN[0] - t0[0]) / 86_400_000;
  return stakingYield(tN[1] / uN[1], t0[1] / u0[1], days);
}

export function efficientOption(
  asset: MarginAsset,
  inputs: {
    exchangeRate: number | null;
    stakingYield: number | null;
    tokenUsd: number | null;
    underlyingUsd: number | null;
    exitLiquidityUsd: number | null;
  }
): EfficientOption | null {
  if (!asset.mint || !asset.isActive) return null;
  const gap =
    inputs.tokenUsd !== null && inputs.underlyingUsd !== null && inputs.underlyingUsd > 0
      ? pegGap(inputs.tokenUsd, inputs.underlyingUsd, inputs.exchangeRate ?? 1)
      : null;
  return {
    margin: asset.symbol,
    mint: asset.mint,
    decimals: asset.decimals,
    discountBps: asset.discountBps,
    globalHeadroomUnits: (asset.maxGlobalUnits > asset.currGlobalUnits ? asset.maxGlobalUnits - asset.currGlobalUnits : BigInt(0)).toString(),
    exchangeRate: inputs.exchangeRate,
    stakingYield: inputs.stakingYield,
    peg: gap === null ? null : { gap, flagged: Math.abs(gap) > MAX_MARGIN_PEG_GAP },
    exitLiquidityUsd: inputs.exitLiquidityUsd,
  };
}

/** Of the margin tokens that hedge one perp (JitoSOL and hSOL on SOL), the one with the higher 30-day staking yield. */
export function defaultMarginOption<T extends EfficientOption>(options: readonly T[]): T | null {
  return options.reduce<T | null>((best, o) => (!best || (o.stakingYield ?? -Infinity) > (best.stakingYield ?? -Infinity) ? o : best), null);
}

/**
 * A registry token as margin for its perp. Native SOL has no SPL mint on
 * Phoenix: `nativeMint` (wrapped SOL, what Jupiter swaps and CoinGecko
 * prices) stands in, and it has no peg to check; nor has a liquid staking
 * token without its stake pool's rate. Null for a token Phoenix doesn't map
 * to a perp, or that is switched off.
 */
export function marginOption(
  asset: MarginAsset,
  inputs: Parameters<typeof efficientOption>[1] & { nativeMint: string | null; spotCostBps: number | null; buildable: boolean }
): MarginOption | null {
  if (!asset.perpSymbol) return null;
  const native = asset.mint === null;
  const kind = marginKind(asset.symbol) === "staked" ? "staked" : "efficient";
  const noPeg = native || (kind === "staked" && inputs.exchangeRate === null);
  const option = efficientOption({ ...asset, mint: asset.mint ?? inputs.nativeMint }, noPeg ? { ...inputs, tokenUsd: null } : inputs);
  if (!option) return null;
  return { ...option, kind, perpSymbol: asset.perpSymbol, native, buildable: inputs.buildable, spotCostBps: inputs.spotCostBps };
}

/** The spot_quotes key of a margin token's $1,000 Jupiter round trip, quoted by the hourly cron. */
export const marginQuoteKey = (mint: string) => `margin:${mint}`;

/**
 * The registry tokens that can be margin now, each with the Phoenix market it
 * backs and the mint Jupiter swaps for it (native SOL: the market coin's
 * Solana mint, wrapped SOL). A token whose perp has no Phoenix market in
 * CoinGecko's tickers, or no mint, is left out.
 */
export function marginTargets(
  registry: readonly MarginAsset[],
  markets: readonly Market[],
  spotMints: Record<string, string>
): { token: MarginAsset; market: Market; mint: string }[] {
  return registry.flatMap((token) => {
    if (!token.perpSymbol || !token.isActive) return [];
    const market = markets.find((m) => m.venue.id === SPOT_PERP_VENUE_ID && m.symbol.toUpperCase() === token.perpSymbol);
    const mint = token.mint ?? (market ? spotMints[market.asset.key] : undefined);
    return market && mint ? [{ token, market, mint }] : [];
  });
}

/** A stored round trip for this mint, under the spot quotes' maximum age: its cost in bps; else null. */
export function storedSpotCostBps(quote: SpotQuote | undefined, mint: string, nowSeconds: number): number | null {
  return quote && quote.mint === mint && nowSeconds - quote.quotedAt <= SPOT_QUOTE_MAX_AGE_SECONDS ? quote.costBps : null;
}

/** One perp's margin options as the hedge dialog offers them: the default (defaultMarginOption) first, the rest in registry order. */
export function marginOptionsFor(options: readonly MarginOption[], perpSymbol: string): MarginOption[] {
  const mine = options.filter((o) => o.perpSymbol === perpSymbol.toUpperCase());
  const first = defaultMarginOption(mine);
  return first ? [first, ...mine.filter((o) => o !== first)] : [];
}

/** Thin exit liquidity for the margin token at this size: the same limits as the spot check. */
export function marginExitThin(exitLiquidityUsd: number, amountUsd: number): boolean {
  return exitLiquidityUsd < MIN_EXIT_LIQUIDITY_USD || (shareOf(amountUsd, exitLiquidityUsd) ?? Infinity) > MAX_EXIT_LIQUIDITY_SHARE;
}

export type HedgeSide = {
  capitalUsd: number;
  fundingUsd: number;
  stakingUsd: number;
  feesUsd: number;
  /** Yearly, on everything the hedge ties up. */
  returnOnCapital: number | null;
};

/**
 * Standard vs efficient over a `holdDays` hold on `amountUsd`: the same funding
 * and trading fees; the efficient one ties up spot + haircut top-up instead of
 * twice the amount and earns staking on an LST. Neither close pays Phoenix's
 * 0.50 USDC withdrawal fee: FundFlow withdraws with WithdrawFunds and
 * WithdrawSpot, not the *WithFee instructions Phoenix's app uses.
 */
export function compareHedges(input: {
  amountUsd: number;
  hourlyRate: number;
  feesBps: number;
  holdDays: number;
  option: Pick<EfficientOption, "discountBps" | "stakingYield">;
}): { standard: HedgeSide; efficient: HedgeSide } {
  const { amountUsd, holdDays } = input;
  const fundingUsd = fundingOverDaysUsd(amountUsd, input.hourlyRate, holdDays);
  const tradingFeesUsd = bpsOfUsd(amountUsd, input.feesBps);
  const side = (capitalUsd: number, stakingUsd: number, feesUsd: number): HedgeSide => ({
    capitalUsd,
    fundingUsd,
    stakingUsd,
    feesUsd,
    returnOnCapital: returnOnCapital({ fundingUsd, stakingUsd, feesUsd, capitalUsd, holdDays }),
  });
  return {
    standard: side(standardCapitalUsd(amountUsd), 0, tradingFeesUsd),
    efficient: side(
      efficientCapitalUsd(amountUsd, input.option.discountBps),
      input.option.stakingYield === null ? 0 : stakingOverDaysUsd(amountUsd, input.option.stakingYield, holdDays),
      tradingFeesUsd
    ),
  };
}

/** The USDC top-up an efficient hedge of `amountUsd` needs. */
export const topUpUsd = (amountUsd: number, option: Pick<EfficientOption, "discountBps">) => haircutTopUpUsd(amountUsd, option.discountBps);
