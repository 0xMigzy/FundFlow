// Earn's per-row figures, all from src/lib/math.ts and src/lib/hedge-checks.ts.
import { hedgeCheckList, type CheckLine } from "@/components/scanner/check-list";
import { hedgeChecks, type HedgeChecks } from "@/lib/hedge-checks";
import { formatInteger } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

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

/** "4/4 passed": the checks that passed out of all of them; a warning or missing data doesn't pass. */
export function checksPassed(lines: readonly CheckLine[]): string {
  return `${formatInteger(lines.filter((l) => l.state === "pass").length)}/${formatInteger(lines.length)} passed`;
}
