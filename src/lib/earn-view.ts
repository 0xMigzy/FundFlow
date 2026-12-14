// Pure helpers behind Earn's view: the example hold, data freshness, risk
// labels, sorting and each row's dollar figures.
// Every number comes from src/lib/math.ts.
import type { Grade } from "@/lib/grades";
import {
  bpsOfUsd,
  formatDecimalDays,
  formatInteger,
  formatUsdFine,
  fundingAprFromHourlyRate,
  hedgeReturn,
  holdNetUsd,
  rowReturn,
  standardCapitalUsd,
  type HedgeReturn,
} from "@/lib/math";
import type { Lasting, SpotRow } from "@/lib/scanner-model";

// ---------------------------------------------------------------------------
// The example hold

/**
 * The example hold every return is worked out over (7 days): an example,
 * never a commitment or a filter.
 */
export const EXAMPLE_HOLD_DAYS = 7;

// ---------------------------------------------------------------------------
// The funding basis

type BasisRow = Pick<SpotRow, "avgHourlyRate" | "feesBps" | "stakingYield" | "capitalPerDollar">;

/**
 * A row's projected return held `holdDays` at `leverage`, per $1 hedged, on its
 * funding basis (avgHourlyRate, the 7-day average): math.ts rowReturn
 * unchanged. `.netApr` is the Net APR at that hold (fees spread over it),
 * `.returnOnCapital` the yearly return on everything the hedge ties up. The
 * size doesn't change either: every cost and the funding scale with it.
 */
export function earnReturn(row: BasisRow, holdDays: number, leverage = 1): HedgeReturn {
  return rowReturn({ hourlyRate: row.avgHourlyRate, feesBps: row.feesBps, stakingYield: row.stakingYield, capitalPerDollar: row.capitalPerDollar }, holdDays, leverage);
}

/** "7d", "4d" or "18h": the history behind the funding basis; "now" when it fell back to the current rate. */
export function fundingBasisLabel(row: Pick<SpotRow, "avgDays">): string {
  if (row.avgDays === null) return "now";
  const hours = Math.round(row.avgDays * 24);
  return hours < 24 ? `${formatInteger(hours)}h` : `${formatInteger(Math.round(hours / 24))}d`;
}

const LASTING: Record<Lasting, string> = { marketWide: "Market-wide", aboveMost: "Above most venues", unproven: "Unproven" };

/** "Will it last" in words (scanner-model.ts Lasting). */
export function lastingLabel(lasting: Lasting): string {
  return LASTING[lasting];
}

// ---------------------------------------------------------------------------
// Size per leg

/** The size per leg the checks are run at and the hedge dialog opens with; every figure on Earn is per $1,000 deposited. */
export const DEFAULT_SIZE_USD = 1_000;

// ---------------------------------------------------------------------------
// Freshness

export type Freshness = "live" | "delayed" | "stale";
export type FreshnessSource = "market" | "quotes" | "history";

/** When each source last updated successfully, in ms; null when it has nothing behind the rows (no Turso). */
export type SourceFreshness = { market: number; quotes: number | null; history: number | null };

/** GET /api/earn's body (src/lib/market-data.ts getEarnData). */
export type EarnData = { fetchedAt: number; rows: SpotRow[]; freshness: SourceFreshness };

/**
 * How often each source is expected to update:
 * - market: CoinGecko /derivatives (updated every 30 s) with the venues' own funding, cached 30 s;
 * - quotes: the hourly job's $1,000 Jupiter round trips;
 * - history: the hourly job's stored funding hours (an hour is stored once it has passed, so up to 2 h old).
 */
export const SOURCE_EXPECTED_MS: Record<FreshnessSource, number> = {
  market: 30_000,
  quotes: 60 * 60_000,
  history: 2 * 60 * 60_000,
};

/** Live up to max(60 s, expected), delayed up to max(5 min, 5 × expected), stale after. */
export function freshnessOf(ageMs: number, expectedMs: number): Freshness {
  if (ageMs <= Math.max(60_000, expectedMs)) return "live";
  if (ageMs <= Math.max(5 * 60_000, 5 * expectedMs)) return "delayed";
  return "stale";
}

/** Each source's freshness at `nowMs`; null for a source with nothing behind the rows. */
export function freshnessBySource(freshness: SourceFreshness, nowMs: number): Record<FreshnessSource, Freshness | null> {
  const of = (source: FreshnessSource) => {
    const at = freshness[source];
    return at === null ? null : freshnessOf(nowMs - at, SOURCE_EXPECTED_MS[source]);
  };
  return { market: of("market"), quotes: of("quotes"), history: of("history") };
}

const FRESHNESS_ORDER: readonly Freshness[] = ["live", "delayed", "stale"];

/** The worst of some freshness values (nulls ignored); live when there are none. */
export function worstFreshness(values: readonly (Freshness | null)[]): Freshness {
  return values.reduce<Freshness>((worst, f) => (f !== null && FRESHNESS_ORDER.indexOf(f) > FRESHNESS_ORDER.indexOf(worst) ? f : worst), "live");
}

/** When the oldest out-of-date source last updated: what "Data delayed since" shows; null while no source is stale. */
export function staleSince(freshness: SourceFreshness, nowMs: number): number | null {
  const fresh = freshnessBySource(freshness, nowMs);
  const times = (Object.keys(fresh) as FreshnessSource[]).flatMap((s) => (fresh[s] === "stale" ? [freshness[s] as number] : []));
  return times.length === 0 ? null : Math.min(...times);
}

// ---------------------------------------------------------------------------
// Risk

export type RiskLabel = "Low risk" | "Elevated risk" | "High risk" | "Limited data";

const RISK: Record<Grade, RiskLabel> = { A: "Low risk", B: "Elevated risk", C: "High risk" };

/** The grade in words: A Low risk, B Elevated risk, C High risk; no grade yet (under 7 days of history) Limited data. */
export function riskLabel(row: Pick<SpotRow, "grade">): RiskLabel {
  return row.grade === null ? "Limited data" : RISK[row.grade];
}

/** Lower is less risky: A 0, B 1, C 2, no grade 3. */
export function riskRank(row: Pick<SpotRow, "grade">): number {
  return row.grade === null ? 3 : ["A", "B", "C"].indexOf(row.grade);
}

// ---------------------------------------------------------------------------
// Break-even

/** "3.0 days"; "Not at this funding" when the funding basis earns nothing; "—" without a figure. */
export function breakEvenLabel(row: Pick<SpotRow, "breakEvenDays" | "avgHourlyRate">): string {
  if (row.breakEvenDays !== null) return Number.isFinite(row.breakEvenDays) ? formatDecimalDays(row.breakEvenDays) : "—";
  return row.avgHourlyRate <= 0 ? "Not at this funding" : "—";
}

// ---------------------------------------------------------------------------
// Sorting

export type EarnSortKey = "asset" | "apr" | "roc" | "breakEven" | "risk";
export type SortDir = "asc" | "desc";

/** A row's figure for `key`; null sorts last either way. */
function sortValue(row: SpotRow, key: Exclude<EarnSortKey, "asset">, holdDays: number): number | null {
  switch (key) {
    case "apr":
      return fundingAprOf(row);
    case "roc":
      return earnReturn(row, holdDays).returnOnCapital;
    case "breakEven":
      return row.breakEvenDays !== null && Number.isFinite(row.breakEvenDays) ? row.breakEvenDays : null;
    case "risk":
      return riskRank(row);
  }
}

/**
 * Rows sorted by `key` (`roc` at `holdDays` and 1×). Rows without a figure
 * (an unreachable break-even) go last in both directions; ties keep a fixed
 * order by row key, so equal rows never swap.
 */
export function sortRows(rows: readonly SpotRow[], key: EarnSortKey, dir: SortDir, holdDays: number): SpotRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const values = new Map(rows.map((r) => [r.key, key === "asset" ? null : sortValue(r, key, holdDays)]));
  return [...rows].sort((a, b) => {
    let primary = 0;
    if (key === "asset") {
      primary = sign * a.asset.symbol.localeCompare(b.asset.symbol, "en", { sensitivity: "base" });
    } else {
      const va = values.get(a.key) ?? null;
      const vb = values.get(b.key) ?? null;
      if (va === null || vb === null) primary = va === vb ? 0 : va === null ? 1 : -1;
      else primary = sign * (va - vb);
    }
    return primary || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  });
}

/** Background refresh order: rows already shown keep their places, new rows go after them, gone rows drop out. */
export function stableOrder<T extends { key: string }>(previousKeys: readonly string[], rows: readonly T[]): T[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const kept = previousKeys.flatMap((k) => {
    const row = byKey.get(k);
    return row ? [row] : [];
  });
  const seen = new Set(previousKeys);
  return [...kept, ...rows.filter((r) => !seen.has(r.key))];
}

// ---------------------------------------------------------------------------
// Dollar figures

export type RowEstimates = {
  /** Bought on Jupiter. */
  spotUsd: number;
  /** Sold short on Phoenix. */
  shortUsd: number;
  /** Everything the hedge ties up at this leverage: spot plus USDC margin (size ÷ leverage). */
  capitalUsd: number;
  /** Funding over the hold on the funding basis (the 7-day average). */
  fundingUsd: number;
  /** Every cost to open and close. */
  feesUsd: number;
  /** funding − fees over the hold. */
  netUsd: number;
  /** Net yearly return on capital; null without capital or hold. */
  returnOnCapital: number | null;
};

/** A row's figures for a hedge of `sizeUsd` per leg held `holdDays` at `leverage`, on its funding basis (avgHourlyRate). */
export function rowEstimates(row: SpotRow, sizeUsd: number, holdDays: number, leverage = 1): RowEstimates {
  const capitalUsd = standardCapitalUsd(sizeUsd, leverage);
  const feesUsd = bpsOfUsd(sizeUsd, row.feesBps);
  const projected = hedgeReturn({ amountUsd: sizeUsd, hourlyRate: row.avgHourlyRate, stakingYield: null, feesUsd, capitalUsd, holdDays });
  return {
    spotUsd: sizeUsd,
    shortUsd: sizeUsd,
    capitalUsd,
    fundingUsd: projected.fundingUsd,
    feesUsd,
    netUsd: holdNetUsd({ fundingUsd: projected.fundingUsd, stakingUsd: 0, feesUsd }),
    returnOnCapital: projected.returnOnCapital,
  };
}

/** The figures behind a hold example: rowEstimates' (or the dialog's) over `holdDays`, and the days the fees take to pay back. */
export type HoldExample = Pick<RowEstimates, "fundingUsd" | "feesUsd" | "netUsd"> & { holdDays: number; breakEvenDays: number | null };

/**
 * The example every row and the dialog show, never a promise:
 * "Hold 7 days: earn $10.08 funding · fees $2.55 · net +$7.53 · fees paid back in 1.8 days".
 * Net can be negative.
 * Amounts under $1 keep their first significant digits, so a small hedge never reads "−$0.00".
 */
export function holdExample(x: HoldExample): string {
  const payback =
    x.breakEvenDays !== null && Number.isFinite(x.breakEvenDays) ? `fees paid back in ${formatDecimalDays(x.breakEvenDays)}` : "fees not paid back at today's rate";
  return `Hold ${formatInteger(x.holdDays)} days: earn ${formatUsdFine(x.fundingUsd)} funding · fees ${formatUsdFine(x.feesUsd)} · net ${formatUsdFine(x.netUsd, { signed: true })} · ${payback}`;
}

// ---------------------------------------------------------------------------
// Cash & carry (Scan's first tab, Overview's featured market)

/**
 * Cash & carry's default minimum funding APR: a filter on the funding basis
 * (the 7-day average), never a return. A 5% funding APR on the short is not
 * 5% on the capital the hedge ties up.
 */
export const CASH_CARRY_MIN_APR = 0.05;

/** The row's funding APR on its funding basis (the 7-day average of Phoenix's hourly funding, or the current rate without history). */
export function fundingAprOf(row: Pick<SpotRow, "avgHourlyRate">): number {
  return fundingAprFromHourlyRate(row.avgHourlyRate);
}

/**
 * Estimated net return on capital: yearly, after the round trip's fees, over
 * the 7-day example hold (EXAMPLE_HOLD_DAYS) at `leverage`, on everything the
 * hedge ties up (spot plus USDC margin). Null without capital.
 */
export function netRocOf(row: Pick<SpotRow, "avgHourlyRate" | "feesBps" | "stakingYield" | "capitalPerDollar">, leverage = 1): number | null {
  return earnReturn(row, EXAMPLE_HOLD_DAYS, leverage).returnOnCapital;
}

/** Nothing flags the market right now: its Phoenix book isn't thin, funding hasn't flipped in a day, and its market is open. */
export function isHedgeableRow(row: Pick<SpotRow, "flags">): boolean {
  return row.flags.length === 0;
}

export type CarryCategory = "all" | "crypto" | "tradfi";
/** "recommended": lower risk first, then the higher net return on capital. */
export type CarrySortKey = EarnSortKey | "recommended";

export type CarryFilters = {
  query: string;
  category: CarryCategory;
  /** Minimum funding APR (fraction) on the funding basis. */
  minApr: number;
  watchOnly: boolean;
  hedgeableOnly: boolean;
  /** Until the user sets Hedgeable only: on while a market passes, off when none does (appliedCarryFilters). */
  hedgeableAuto: boolean;
};

export const DEFAULT_CARRY_FILTERS: CarryFilters = {
  query: "",
  category: "all",
  minApr: CASH_CARRY_MIN_APR,
  watchOnly: false,
  hedgeableOnly: true,
  hedgeableAuto: true,
};

const byRowKey = (a: { key: string }, b: { key: string }) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** Lower risk first, then the higher net return on capital at 1×; ties by row key. */
function recommended(rows: readonly SpotRow[]): SpotRow[] {
  const roc = new Map(rows.map((r) => [r.key, netRocOf(r) ?? -Infinity]));
  return [...rows].sort((a, b) => riskRank(a) - riskRank(b) || roc.get(b.key)! - roc.get(a.key)! || byRowKey(a, b));
}

/**
 * Cash & carry's table: rows whose funding APR is at least `minApr` and that
 * match the search (symbol or name), category, watchlist (asset keys) and
 * hedgeable-only filters, in `sort` order (figures at the 7-day example, 1×).
 */
export function carryRows(
  rows: readonly SpotRow[],
  filters: CarryFilters,
  watchlist: readonly string[],
  sort: { key: CarrySortKey; dir: SortDir }
): SpotRow[] {
  const q = filters.query.trim().toLowerCase();
  const watched = new Set(watchlist);
  const kept = rows.filter((r) => {
    if (fundingAprOf(r) < filters.minApr) return false;
    if (q && !r.asset.symbol.toLowerCase().includes(q) && !r.asset.name.toLowerCase().includes(q)) return false;
    if (filters.category === "crypto" && r.asset.kind !== "coin") return false;
    if (filters.category === "tradfi" && r.asset.kind !== "rwa") return false;
    if (filters.watchOnly && !watched.has(r.asset.key)) return false;
    if (filters.hedgeableOnly && !isHedgeableRow(r)) return false;
    return true;
  });
  return sort.key === "recommended" ? recommended(kept) : sortRows(kept, sort.key, sort.dir, EXAMPLE_HOLD_DAYS);
}

/**
 * The filters Cash & carry applies. Hedgeable only on auto (the default,
 * until the user sets it) stays on while at least one market matching the
 * other filters passes the risk rules, and turns off when none does but some
 * match the rest: `autoOff` says so, for the "Showing all markets" line.
 */
export function appliedCarryFilters(
  rows: readonly SpotRow[],
  filters: CarryFilters,
  watchlist: readonly string[]
): { filters: CarryFilters; autoOff: boolean } {
  if (!filters.hedgeableAuto || !filters.hedgeableOnly) return { filters, autoOff: false };
  const rest = carryRows(rows, { ...filters, hedgeableOnly: false }, watchlist, BY_ASSET);
  if (rest.length === 0 || rest.some(isHedgeableRow)) return { filters, autoOff: false };
  return { filters: { ...filters, hedgeableOnly: false }, autoOff: true };
}

const BY_ASSET = { key: "asset", dir: "asc" } as const;

/**
 * Markets that pay after fees: open, funding unflipped in a day and a
 * positive estimated net return on capital over the 7-day example (Phoenix
 * and Jupiter fees included), with no minimum funding APR, in Scan's Cash &
 * carry default order (lower risk, then the better net return). A thin book
 * doesn't rule a market out (its risk label says so). Overview's count,
 * featured market and Earn's default market.
 */
export function payingRows(rows: readonly SpotRow[]): SpotRow[] {
  return recommended(
    rows.filter((r) => !r.flags.includes("marketClosed") && !r.flags.includes("fundingFlipped") && earnReturn(r, EXAMPLE_HOLD_DAYS).netApr > 0)
  );
}

/** Overview's featured Cash & carry market and Earn's default: the first of payingRows; null when none pays after fees. */
export function featuredRow(rows: readonly SpotRow[]): SpotRow | null {
  return payingRows(rows)[0] ?? null;
}
