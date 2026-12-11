import { holdExample } from "@/lib/earn-view";
import { MAX_MARGIN_PEG_GAP } from "@/lib/efficient-option";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS, type HedgeChecks } from "@/lib/hedge-checks";
import type { MarginOption } from "@/lib/hedge-row";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyEarnedUsd,
  efficientCapitalUsd,
  efficientMaxLeverage,
  efficientTopUpUsd,
  formatLeverage,
  hedgeReturn,
  holdNetUsd,
  liquidationPriceUsd,
  liquidationRise,
  MAX_HEDGE_LEVERAGE,
  maxLeverageAt,
  rowReturn,
  standardCapitalUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

export const USDC = "USDC";

/** The hedge as chosen in the dialog: size, hold, margin and leverage, with everything worked out from them. */
export type Plan = {
  amountUsd: number;
  holdDays: number;
  leverage: number;
  /** null: USDC margin (the Standard hedge). */
  option: MarginOption | null;
  feesBps: number | null;
  feesUsd: number | null;
  capitalUsd: number;
  /** USDC on Phoenix: the margin (Standard) or the haircut top-up (Efficient). */
  usdcOnPhoenixUsd: number;
  returnOnCapital: number | null;
  /** "Hold 7 days: earn … · fees … · net … · fees paid back in …" (earn-view holdExample); null without a fee figure. */
  example: string | null;
  /** Efficient only: the leverage it reaches with no top-up. */
  efficientMax: number | null;
  /** The market's limit at this size (5× without Phoenix's figures). */
  marketMax: number;
  liquidation: { priceUsd: number; rise: number } | null;
  checks: HedgeChecks;
};

export function plan(row: SpotRow, input: { amountUsd: number; holdDays: number; leverage: number; option: MarginOption | null }): Plan {
  const { amountUsd, holdDays, option } = input;
  const efficientMax = option ? efficientMaxLeverage(option.discountBps) : null;
  // Efficient never goes past its own max: past it, the dialog offers the Standard hedge instead.
  const leverage = efficientMax === null ? input.leverage : Math.min(input.leverage, efficientMax);
  // The row's own margin: the very figures the Earn table shows (math.ts rowReturn), so table and dialog agree.
  const ownMargin = (option?.token ?? USDC) === row.margin;
  const spotCostBps = option ? option.spotCostBps : row.usdcSpotCostBps;
  const feesBps = ownMargin ? row.feesBps : spotCostBps === null ? null : row.perpFeesBps + spotCostBps;
  const feesUsd = feesBps === null ? null : bpsOfUsd(amountUsd, feesBps);
  const capitalUsd = option ? efficientCapitalUsd(amountUsd, option.discountBps, leverage) : standardCapitalUsd(amountUsd, leverage);
  const stakingYield = option?.kind === "staked" ? option.stakingYield : null;
  const projected = feesUsd === null ? null : hedgeReturn({ amountUsd, hourlyRate: row.hourlyRate, stakingYield, feesUsd, capitalUsd, holdDays });
  const returnOnCapital = ownMargin ? rowReturn(row, holdDays, leverage).returnOnCapital : (projected?.returnOnCapital ?? null);
  const example =
    projected && feesUsd !== null
      ? holdExample({
          holdDays,
          fundingUsd: projected.fundingUsd,
          stakingUsd: projected.stakingUsd,
          feesUsd,
          netUsd: holdNetUsd({ fundingUsd: projected.fundingUsd, stakingUsd: projected.stakingUsd, feesUsd }),
          breakEvenDays: breakEvenDays(feesUsd, dailyEarnedUsd(amountUsd, row.hourlyRate, stakingYield)),
        })
      : null;
  const limits = row.leverageLimits;
  const liquidationAt =
    limits && row.markPriceUsd !== null
      ? liquidationPriceUsd({
          margin: option ? { discountBps: option.discountBps, exchangeRate: option.exchangeRate ?? 1 } : "usdc",
          entryPriceUsd: row.markPriceUsd,
          leverage,
          maintenanceFraction: limits.maintenanceFraction,
        })
      : null;
  const tokenised = !option && row.asset.kind === "rwa";
  const inputs = row.checkInputs ?? NO_CHECK_INPUTS;
  const checks = hedgeChecks({
    ...inputs,
    ...(option ? { liquidityUsd: option.exitLiquidityUsd, rwaUsd: null } : {}),
    marginPeg: option?.peg ? { symbol: option.token, limit: MAX_MARGIN_PEG_GAP, ...option.peg } : null,
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised,
  });
  return {
    amountUsd,
    holdDays,
    leverage,
    option,
    feesBps,
    feesUsd,
    capitalUsd,
    usdcOnPhoenixUsd: option ? efficientTopUpUsd(amountUsd, option.discountBps, leverage) : capitalUsd - amountUsd,
    returnOnCapital,
    example,
    efficientMax,
    marketMax: limits ? maxLeverageAt(limits, amountUsd) : MAX_HEDGE_LEVERAGE,
    liquidation:
      liquidationAt !== null && row.markPriceUsd !== null
        ? { priceUsd: liquidationAt, rise: liquidationRise(liquidationAt, row.markPriceUsd) }
        : null,
    checks,
  };
}

export const limitReason = (max: number, symbol: string) => `Phoenix allows up to ${formatLeverage(max)} on ${symbol} at this size.`;

/** Why a review row needs a closer look: its failed checks at this size, and a thin Phoenix book. */
export function reviewReasons(row: SpotRow, checks: HedgeChecks): string[] {
  const reasons = failedChecks(checks).map((f) => f.reason);
  if (row.flags.includes("thinBook")) reasons.push(`Thin Phoenix book: little ${row.asset.symbol} trades there, so getting out can cost more.`);
  return reasons;
}
