// What an efficient hedge offers on a Spot + perp row, and how it compares
// with the standard one. Pure: src/lib/market-data.ts loads the inputs
// (Phoenix's live collateral registry, the stake pool, CoinGecko).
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
import type { MarginAsset } from "@/lib/phoenix-collateral";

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
export function defaultMarginOption(options: readonly EfficientOption[]): EfficientOption | null {
  return options.reduce<EfficientOption | null>((best, o) => (!best || (o.stakingYield ?? -Infinity) > (best.stakingYield ?? -Infinity) ? o : best), null);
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
