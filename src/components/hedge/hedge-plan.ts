import { holdExample } from "@/lib/earn-view";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS, type HedgeChecks } from "@/lib/hedge-checks";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyEarnedUsd,
  formatLeverage,
  hedgeReturn,
  holdNetUsd,
  liquidationPriceUsd,
  liquidationRise,
  MAX_HEDGE_LEVERAGE,
  maxLeverageAt,
  perThousandPerDayUsd,
  standardCapitalUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** The hedge as chosen in the dialog: size, hold and leverage, with everything worked out from them. */
export type Plan = {
  amountUsd: number;
  holdDays: number;
  leverage: number;
  feesBps: number;
  feesUsd: number;
  /** Size + size ÷ leverage: the spot plus the USDC margin on Phoenix. */
  capitalUsd: number;
  /** USDC margin for the short: size ÷ leverage. */
  marginUsd: number;
  /** Net yearly return on that capital, after fees, over the example hold. */
  returnOnCapital: number | null;
  /** Dollars a day per $1,000 deposited, at this leverage. */
  perThousandPerDayUsd: number | null;
  /** Days of funding that pay back the fees; null when funding earns nothing. */
  breakEvenDays: number | null;
  /** "Hold 7 days: earn … · fees … · net … · fees paid back in …" (earn-view holdExample). */
  example: string;
  /** Phoenix's limit on this market at this size, at most FundFlow's 3×. */
  marketMax: number;
  liquidation: { priceUsd: number; rise: number } | null;
  checks: HedgeChecks;
};

export function plan(row: SpotRow, input: { amountUsd: number; holdDays: number; leverage: number }): Plan {
  const { amountUsd, holdDays, leverage } = input;
  const feesUsd = bpsOfUsd(amountUsd, row.feesBps);
  const capitalUsd = standardCapitalUsd(amountUsd, leverage);
  const projected = hedgeReturn({ amountUsd, hourlyRate: row.avgHourlyRate, stakingYield: null, feesUsd, capitalUsd, holdDays });
  const payback = breakEvenDays(feesUsd, dailyEarnedUsd(amountUsd, row.avgHourlyRate, null));
  const limits = row.leverageLimits;
  const liquidationAt =
    limits && row.markPriceUsd !== null
      ? liquidationPriceUsd({ margin: "usdc", entryPriceUsd: row.markPriceUsd, leverage, maintenanceFraction: limits.maintenanceFraction })
      : null;
  return {
    amountUsd,
    holdDays,
    leverage,
    feesBps: row.feesBps,
    feesUsd,
    capitalUsd,
    marginUsd: capitalUsd - amountUsd,
    returnOnCapital: projected.returnOnCapital,
    perThousandPerDayUsd: projected.returnOnCapital === null ? null : perThousandPerDayUsd(projected.returnOnCapital),
    breakEvenDays: payback,
    example: holdExample({
      holdDays,
      fundingUsd: projected.fundingUsd,
      feesUsd,
      netUsd: holdNetUsd({ fundingUsd: projected.fundingUsd, stakingUsd: 0, feesUsd }),
      breakEvenDays: payback,
    }),
    marketMax: limits ? maxLeverageAt(limits, amountUsd) : MAX_HEDGE_LEVERAGE,
    liquidation:
      liquidationAt !== null && row.markPriceUsd !== null ? { priceUsd: liquidationAt, rise: liquidationRise(liquidationAt, row.markPriceUsd) } : null,
    checks: hedgeChecks({
      ...(row.checkInputs ?? NO_CHECK_INPUTS),
      apr: row.apr,
      hourlyRate: row.hourlyRate,
      amountUsd,
      tokenised: row.asset.kind === "rwa",
    }),
  };
}

export const limitReason = (max: number) => `Phoenix allows up to ${formatLeverage(max)} on this market`;

/** Why a review row needs a closer look: its failed checks at this size, and a thin Phoenix book. */
export function reviewReasons(row: SpotRow, checks: HedgeChecks): string[] {
  const reasons = failedChecks(checks).map((f) => f.reason);
  if (row.flags.includes("thinBook")) reasons.push(`Thin Phoenix book: little ${row.asset.symbol} trades there, so getting out can cost more.`);
  return reasons;
}
