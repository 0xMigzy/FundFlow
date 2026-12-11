// Earn's per-row figures, all from src/lib/math.ts and src/lib/hedge-checks.ts.
import { hedgeCheckList, type CheckLine } from "@/components/scanner/check-list";
import { MAX_MARGIN_PEG_GAP } from "@/lib/efficient-option";
import { hedgeChecks, type HedgeChecks } from "@/lib/hedge-checks";
import { efficientCapitalUsd, efficientMaxLeverage, maxLeverageAt, standardCapitalUsd } from "@/lib/math";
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

/** Lowest and highest of some numbers; null when there are none. */
export function rangeOf(values: readonly number[]): { min: number; max: number } | null {
  if (values.length === 0) return null;
  return { min: Math.min(...values), max: Math.max(...values) };
}

/** Distinct haircuts (bps) of the efficient rows' margin tokens. */
export function haircutsOf(rows: readonly SpotRow[]): number[] {
  return [...new Set(rows.flatMap((r) => (r.marginOption ? [r.marginOption.discountBps] : [])))];
}

/** Capital at a size: the standard hedge at 1×, or the efficient range across margin tokens. */
export function capitalRange(type: "standard" | "efficient", efficientRows: readonly SpotRow[], amountUsd: number) {
  if (type === "standard") {
    const c = standardCapitalUsd(amountUsd, DEFAULT_LEVERAGE);
    return { min: c, max: c };
  }
  return rangeOf(haircutsOf(efficientRows).map((d) => efficientCapitalUsd(amountUsd, d, DEFAULT_LEVERAGE)));
}

/** Range of the efficient hedge's max leverage across margin tokens: 1 ÷ (1 − haircut). */
export function efficientLeverageRange(efficientRows: readonly SpotRow[]) {
  return rangeOf(haircutsOf(efficientRows).map(efficientMaxLeverage));
}
