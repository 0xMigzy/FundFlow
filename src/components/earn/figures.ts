// Earn's per-row figures, all from src/lib/math.ts and src/lib/hedge-checks.ts.
import { hedgeCheckList, type CheckLine } from "@/components/scanner/check-list";
import { MAX_MARGIN_PEG_GAP } from "@/lib/efficient-option";
import { hedgeChecks, type HedgeChecks } from "@/lib/hedge-checks";
import { formatInteger, maxLeverageAt } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE, LEVERAGE_OPTIONS } from "@/lib/venues";

/** Highest leverage Phoenix allows on a standard row at this size; 1× without its live limits. */
export function standardMax(row: SpotRow, amountUsd: number): number {
  return row.leverageLimits ? maxLeverageAt(row.leverageLimits, amountUsd) : DEFAULT_LEVERAGE;
}

/** Highest leverage option at or under `max`. */
export function clampLeverage(leverage: number, max: number): number {
  const allowed = LEVERAGE_OPTIONS.filter((l) => l <= max);
  return Math.min(leverage, allowed[allowed.length - 1] ?? DEFAULT_LEVERAGE);
}

/** Thin books and Phoenix-only rates get a second look before hedging. */
export function needsReview(row: SpotRow): boolean {
  return row.flags.includes("thinBook") || row.checks.lasting?.verdict === "phoenixOnly";
}

/** The CoinGecko checks rerun for the size entered; without inputs, the $1,000 ones the row came with. */
export function checksFor(row: SpotRow, amountUsd: number): HedgeChecks {
  if (!row.checkInputs) return row.checks;
  const option = row.marginOption;
  return hedgeChecks({
    ...row.checkInputs,
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised: row.asset.kind === "rwa",
    ...(option ? { marginPeg: option.peg ? { symbol: option.token, limit: MAX_MARGIN_PEG_GAP, ...option.peg } : null } : {}),
  });
}

/** The checks as named lines, with the margin token's peg for an efficient row. */
export function checkLinesFor(row: SpotRow, checks: HedgeChecks): CheckLine[] {
  return hedgeCheckList(checks, row.marginOption ? { tokenised: false, margin: row.margin } : { tokenised: row.asset.kind === "rwa" });
}

/** "4/4 passed": the checks that passed out of all of them; a warning or missing data doesn't pass. */
export function checksPassed(lines: readonly CheckLine[]): string {
  return `${formatInteger(lines.filter((l) => l.state === "pass").length)}/${formatInteger(lines.length)} passed`;
}
