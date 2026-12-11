// Earn's per-row figures at a chosen hold and leverage, all from src/lib/math.ts.
import {
  efficientCapitalUsd,
  efficientMaxLeverage,
  efficientTopUpUsd,
  liquidationPriceUsd,
  liquidationRise,
  maxLeverageAt,
  rowReturn,
  standardCapitalUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE, LEVERAGE_OPTIONS } from "@/lib/venues";

/** Hedge size the "per $1,000" figures are for. */
export const PER_USD = 1000;

/** Return on capital at a hold and leverage (null without capital). */
export function returnAt(row: SpotRow, holdDays: number, leverage: number = DEFAULT_LEVERAGE): number | null {
  return rowReturn(row, holdDays, leverage).returnOnCapital;
}

/** Capital tied up per $1,000 hedged at this leverage. */
export function capitalPerThousand(row: SpotRow, leverage: number): number {
  const option = row.marginOption;
  return option ? efficientCapitalUsd(PER_USD, option.discountBps, leverage) : standardCapitalUsd(PER_USD, leverage);
}

/** The most an efficient row's margin token can back: no USDC top-up left. */
export function efficientMax(row: SpotRow): number {
  return row.marginOption ? efficientMaxLeverage(row.marginOption.discountBps) : DEFAULT_LEVERAGE;
}

/** An efficient row at this leverage puts up no USDC beyond the token. */
export function noTopUp(row: SpotRow, leverage: number): boolean {
  return row.marginOption !== null && efficientTopUpUsd(PER_USD, row.marginOption.discountBps, leverage) === 0;
}

/** Highest leverage Phoenix allows on a standard row at this size; 1× without its live limits. */
export function standardMax(row: SpotRow, amountUsd: number): number {
  return row.leverageLimits ? maxLeverageAt(row.leverageLimits, amountUsd) : DEFAULT_LEVERAGE;
}

/** Highest leverage option at or under `max`. */
export function clampLeverage(leverage: number, max: number): number {
  const allowed = LEVERAGE_OPTIONS.filter((l) => l <= max);
  return Math.min(leverage, allowed[allowed.length - 1] ?? DEFAULT_LEVERAGE);
}

/** Price rise, as a fraction, that liquidates the short; null without Phoenix's mark or limits. */
export function liquidationRiseAt(row: SpotRow, leverage: number): number | null {
  if (row.markPriceUsd === null || row.leverageLimits === null) return null;
  const option = row.marginOption;
  const price = liquidationPriceUsd({
    margin: option ? { discountBps: option.discountBps, exchangeRate: option.exchangeRate ?? 1 } : "usdc",
    entryPriceUsd: row.markPriceUsd,
    leverage,
    maintenanceFraction: row.leverageLimits.maintenanceFraction,
  });
  return price === null ? null : liquidationRise(price, row.markPriceUsd);
}

/** Thin books and Phoenix-only rates get a second look before hedging. */
export function needsReview(row: SpotRow): boolean {
  return row.flags.includes("thinBook") || row.checks.lasting?.verdict === "phoenixOnly";
}

/** Graded rows first, then "Building history", then thin books; best return within each. */
export function standardOrder(rows: readonly SpotRow[], holdDays: number): SpotRow[] {
  const tier = (r: SpotRow) => (r.flags.includes("thinBook") ? 2 : r.status === "graded" ? 0 : 1);
  return [...rows].sort((a, b) => tier(a) - tier(b) || (returnAt(b, holdDays) ?? -Infinity) - (returnAt(a, holdDays) ?? -Infinity));
}

/** "A", "A and B", "A, B and C". */
export function listWords(words: readonly string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
