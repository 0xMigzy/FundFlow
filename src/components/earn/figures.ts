// Earn's figures, all from src/lib/math.ts and src/lib/hedge-checks.ts. Yields use the row's 7-day average funding
// (avgHourlyRate); execution keeps the live rate.
import { hedgeCheckList, type CheckLine } from "@/components/scanner/check-list";
import { HOLD_OPTIONS } from "@/lib/earn-view";
import { hedgeChecks, type HedgeChecks } from "@/lib/hedge-checks";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  fundingAprFromHourlyRate,
  formatInteger,
  hedgeReturn,
  standardCapitalUsd,
  usdcMarginUsd,
  walletUsdcNeededUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

export type HoldDays = (typeof HOLD_OPTIONS)[number];

/** Round-trip cost at `amountUsd` and the days of average funding that pay it back (null when funding earns nothing). */
export function costAt(row: Pick<SpotRow, "feesBps" | "avgHourlyRate">, amountUsd: number): { costUsd: number; breakEvenDays: number | null } {
  const costUsd = bpsOfUsd(amountUsd, row.feesBps);
  return { costUsd, breakEvenDays: breakEvenDays(costUsd, dailyFundingUsd(amountUsd, row.avgHourlyRate)) };
}

/** Yearly funding APR of the 7-day average and of the next hour. */
export function fundingAprs(row: Pick<SpotRow, "avgHourlyRate" | "nextHourRate">): { average: number; nextHour: number } {
  return { average: fundingAprFromHourlyRate(row.avgHourlyRate), nextHour: fundingAprFromHourlyRate(row.nextHourRate) };
}

/**
 * The market card's figures before fees at the ticket's amount and leverage: yearly return on capital
 * (spot + margin) and dollars a day, from the 7-day average funding.
 */
export function cardFigures(row: Pick<SpotRow, "avgHourlyRate">, amountUsd: number, leverage: number): { aprOnCapital: number | null; perDayUsd: number } {
  const r = hedgeReturn({
    amountUsd,
    hourlyRate: row.avgHourlyRate,
    stakingYield: null,
    feesUsd: 0,
    capitalUsd: standardCapitalUsd(amountUsd, leverage),
    holdDays: 365,
  });
  return { aprOnCapital: r.returnOnCapital, perDayUsd: dailyFundingUsd(amountUsd, row.avgHourlyRate) };
}

export type TicketFees = {
  /** Phoenix's taker fee in and out with its spread (perpFeesBps). */
  perpFeesUsd: number;
  /** Jupiter's price impact on the buy; null until quoted. */
  priceImpactUsd: number | null;
  /** What getting in costs: half of Phoenix's round trip plus the swap's price impact; null until quoted. */
  entryCostUsd: number | null;
  /** USDC margin for the short at this leverage. */
  marginUsd: number;
  /** Spot plus margin: the USDC the hedge ties up. */
  capitalUsd: number;
  /** What the wallet pays: the spot plus whatever margin free Phoenix collateral doesn't cover (all of it when unknown). */
  walletNeededUsd: number;
};

/**
 * The ticket's fee box and wallet needs. `priceImpact` is a fraction (0.001 = 0.1%); `idleMarginUsd` is the
 * wallet's free Phoenix collateral, null when unknown.
 */
export function ticketFees(
  row: Pick<SpotRow, "perpFeesBps">,
  amountUsd: number,
  leverage: number,
  priceImpact: number | null,
  idleMarginUsd: number | null
): TicketFees {
  const marginUsd = usdcMarginUsd(amountUsd, leverage);
  const perpFeesUsd = bpsOfUsd(amountUsd, row.perpFeesBps);
  const priceImpactUsd = priceImpact === null ? null : bpsOfUsd(amountUsd, priceImpact * 10_000);
  return {
    perpFeesUsd,
    priceImpactUsd,
    entryCostUsd: priceImpactUsd === null ? null : bpsOfUsd(amountUsd, row.perpFeesBps / 2) + priceImpactUsd,
    marginUsd,
    capitalUsd: standardCapitalUsd(amountUsd, leverage),
    walletNeededUsd: walletUsdcNeededUsd(amountUsd, marginUsd, idleMarginUsd),
  };
}

/** Thin books and Phoenix-only rates get a second look before signing. */
export function needsReview(row: SpotRow): boolean {
  return row.flags.includes("thinBook") || row.checks.lasting?.verdict === "phoenixOnly";
}

/** The CoinGecko checks rerun for the size entered; without inputs, the $1,000 ones the row came with. */
export function checksFor(row: SpotRow, amountUsd: number): HedgeChecks {
  if (!row.checkInputs) return row.checks;
  return hedgeChecks({ ...row.checkInputs, apr: row.apr, hourlyRate: row.hourlyRate, amountUsd, tokenised: row.asset.kind === "rwa" });
}

/** The checks as named lines, with the stock peg for a tokenised stock. */
export function checkLinesFor(row: SpotRow, checks: HedgeChecks): CheckLine[] {
  return hedgeCheckList(checks, { tokenised: row.asset.kind === "rwa" });
}

/** "4/4": the checks that passed out of all of them; a warning or missing data doesn't pass. */
export function checksPassed(lines: readonly CheckLine[]): string {
  return `${formatInteger(lines.filter((l) => l.state === "pass").length)}/${formatInteger(lines.length)}`;
}
