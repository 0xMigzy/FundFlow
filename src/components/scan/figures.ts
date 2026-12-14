// Scan's labels and per-view figures. Rates and spreads come from
// src/lib/scan-routes.ts and src/lib/earn-view.ts; everything here is
// wording, counts, freshness, inputs and stored page state.
import type { Benchmark } from "@/lib/benchmark";
import {
  freshnessBySource,
  freshnessOf,
  fundingBasisLabel,
  type CarrySortKey,
  type Freshness,
  type FreshnessSource,
  type SortDir,
  type SourceFreshness,
} from "@/lib/earn-view";
import { LASTING_BAND, PHOENIX_ONLY_RATIO } from "@/lib/hedge-checks";
import { formatAge, formatInteger, fundingAprFromHourlyRate, secondsSince } from "@/lib/math";
import type { RouteType, RouteWarning, ScanSortKey, ScanVenue } from "@/lib/scan-routes";
import type { Flag, SpotRow } from "@/lib/scanner-model";

export type CriticalWarning = Exclude<RouteWarning, "limitedHistory">;

/** The warnings a row shows, as risk issues; limited history shows as "Collecting history (N of 168 h)" in the Risk column instead. */
export const CRITICAL_WARNINGS: readonly CriticalWarning[] = ["marketClosed", "fundingFlipped", "lowLiquidity", "staleData"];

export const WARNING_LABEL: Record<CriticalWarning, string> = {
  marketClosed: "Market closed",
  fundingFlipped: "Funding changed direction in the last day",
  lowLiquidity: "Low liquidity",
  staleData: "Stale data",
};

/** A route's warnings as risk issues, most important first: "market closed", "low liquidity". */
export function routeRiskIssues(warnings: readonly RouteWarning[]): string[] {
  return CRITICAL_WARNINGS.filter((w) => warnings.includes(w)).map((w) => RISK_ISSUE[w]);
}

/** WARNING_LABEL shortened for the one-line risk: it shares a table cell with the risk label. */
const RISK_ISSUE: Record<CriticalWarning, string> = {
  marketClosed: "market closed",
  fundingFlipped: "rate changed direction in 24 h",
  lowLiquidity: "low liquidity",
  staleData: "stale data",
};

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The mark on a route above SCAN_OUTLIER_APR, listed only with "Show outliers" on. */
export const OUTLIER_LABEL = "Unusual rate, check the venue";

export const SORT_OPTIONS: readonly { key: ScanSortKey; label: string }[] = [
  { key: "spread", label: "Best funding spread" },
  { key: "aprDesc", label: "Highest Gross APR" },
  { key: "aprAsc", label: "Lowest Gross APR" },
  { key: "risk", label: "Lowest risk" },
  { key: "liquidity", label: "Highest liquidity" },
  { key: "openInterest", label: "Highest open interest" },
  { key: "volume", label: "Highest 24h volume" },
  { key: "asset", label: "Name" },
];

export const sortLabel = (key: ScanSortKey) => SORT_OPTIONS.find((o) => o.key === key)?.label ?? key;

export const ROUTE_TYPE_LABEL: Record<RouteType, string> = {
  "dex-dex": "DEX ↔ DEX",
  "dex-cex": "DEX ↔ CEX",
  "cex-cex": "CEX ↔ CEX",
};

/** "Phoenix", "Phoenix and BULK", "Phoenix, BULK and Pacifica". */
export function nameList(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** A settlement interval in words: 1 → "1 hour", 8 → "8 hours", 0.5 → "30 minutes". */
export function intervalLabel(hours: number): string {
  if (hours < 1) return `${formatInteger(hours * 60)} minutes`;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

// ---------------------------------------------------------------------------
// Venue freshness

export type VenueState = Freshness | "noData";
export type VenueIssue = { venue: ScanVenue; state: Exclude<VenueState, "live">; reason: string };
export type VenueFreshness = {
  live: number;
  total: number;
  /** Delayed, stale and no-data venues: no data first, then stale, then delayed, each by name. */
  issues: VenueIssue[];
  /** The worst state across venues: live only when every venue is. */
  overall: VenueState;
};

const ISSUE_ORDER: Record<VenueIssue["state"], number> = { noData: 0, stale: 1, delayed: 2 };

/** One venue's state at `nowMs`: no data when it has none or can't be used, else freshnessOf its last read. */
export function venueState(venue: ScanVenue, nowMs: number): VenueState {
  if (venue.fetchedAt === null || venue.unavailable !== null) return "noData";
  return freshnessOf(nowMs - venue.fetchedAt, venue.expectedMs);
}

/** How many tracked venues are live at `nowMs`, and why the others aren't. */
export function venueFreshness(venues: readonly ScanVenue[], nowMs: number): VenueFreshness {
  const issues: VenueIssue[] = [];
  for (const venue of venues) {
    const state = venueState(venue, nowMs);
    if (state === "live") continue;
    const expected = `expected every ${formatAge(Math.round(venue.expectedMs / 1000))}`;
    const reason =
      state === "noData"
        ? (venue.unavailable ?? "No rates right now.")
        : `Last updated ${formatAge(secondsSince(venue.fetchedAt ?? nowMs, nowMs))} ago (${expected}).`;
    issues.push({ venue, state, reason });
  }
  issues.sort((a, b) => ISSUE_ORDER[a.state] - ISSUE_ORDER[b.state] || a.venue.name.localeCompare(b.venue.name, "en"));
  const overall: VenueState = issues.some((i) => i.state === "noData" || i.state === "stale") ? "stale" : issues.length > 0 ? "delayed" : "live";
  return { live: venues.length - issues.length, total: venues.length, issues, overall };
}

// ---------------------------------------------------------------------------
// Cross-venue comparison

export type MedianVerdict = "marketWide" | "aboveMarket" | "belowMarket" | "venueSpecific";

export const MEDIAN_LABEL: Record<MedianVerdict, string> = {
  marketWide: "Market-wide funding",
  aboveMarket: "Above most venues",
  belowMarket: "Below most venues",
  venueSpecific: "Venue-specific funding",
};

/**
 * A leg's funding against the CoinGecko market median, with Earn's bands
 * (src/lib/hedge-checks.ts) for either sign: within ±LASTING_BAND of the
 * median is market-wide, over PHOENIX_ONLY_RATIO times it (same sign) is
 * venue-specific, otherwise above or below. Never a forecast.
 */
export function medianVerdict(hourlyRate: number, median: Benchmark): MedianVerdict {
  const apr = fundingAprFromHourlyRate(hourlyRate);
  if (median.medianApr === 0) return apr === 0 ? "marketWide" : "venueSpecific";
  const ratio = apr / median.medianApr;
  if (Math.abs(ratio - 1) <= LASTING_BAND) return "marketWide";
  if (ratio > PHOENIX_ONLY_RATIO) return "venueSpecific";
  return apr > median.medianApr ? "aboveMarket" : "belowMarket";
}

// ---------------------------------------------------------------------------
// Aggregates

/** The sum of the known values and how many there were; null when none is known. */
export function sumKnown(values: readonly (number | null)[]): { total: number; count: number } | null {
  let total = 0;
  let count = 0;
  for (const v of values) {
    if (v === null) continue;
    total += v;
    count += 1;
  }
  return count === 0 ? null : { total, count };
}

// ---------------------------------------------------------------------------
// Tabs

export type ScanTab = "carry" | "perp";

/** `?tab=carry` or `?tab=perp` (or a stored tab); null for anything else. */
export function parseScanTab(value: unknown): ScanTab | null {
  return value === "carry" || value === "perp" ? value : null;
}

/**
 * What `/scan?tab=perp&route=<marketKey>` does once rates load: expand the
 * market when the current filters list it; when only the default filters
 * would, put those back first; otherwise (an unknown market, or one no
 * filters list right now) nothing.
 */
export function routeLinkAction(marketKey: string, shownKeys: readonly string[], defaultKeys: readonly string[]): "ignore" | "expand" | "resetAndExpand" {
  if (shownKeys.includes(marketKey)) return "expand";
  return defaultKeys.includes(marketKey) ? "resetAndExpand" : "ignore";
}

// ---------------------------------------------------------------------------
// Minimum APR inputs

/** The most a minimum APR input accepts either way, in percent. */
const MAX_PERCENT_INPUT = 10_000;

/** "5", " 12.5 % ", "0,5" or "-2" as a fraction (0.05, 0.125, 0.005, −0.02); null while it isn't a number in range. */
export function parsePercentInput(text: string): number | null {
  const cleaned = text.trim().replace(/%$/, "").trim().replace(",", ".").replace("−", "-");
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const percent = Number(cleaned);
  if (!Number.isFinite(percent) || Math.abs(percent) > MAX_PERCENT_INPUT) return null;
  return percent / 100;
}

/** A fraction as the input's text in percent, up to two decimals: 0.05 → "5", 0.125 → "12.5", −0.02 → "-2". */
export function percentInputText(fraction: number): string {
  const percent = Number((fraction * 100).toFixed(2));
  return String(percent === 0 ? 0 : percent);
}

// ---------------------------------------------------------------------------
// Cash & carry

/** The funding basis under a Funding APR: "7d avg" (or "18h avg" with less history), "now" without history. */
export function fundingBasisText(row: Pick<SpotRow, "avgDays">): string {
  const basis = fundingBasisLabel(row);
  return basis === "now" ? "now" : `${basis} avg`;
}

/** Critical market warnings in a fixed order. */
const FLAG_ORDER: readonly Flag[] = ["marketClosed", "fundingFlipped", "thinBook"];

/** A Cash & carry flag in words; a flip says which way, from the current rate's sign. */
export function flagLabel(flag: Flag, nowRate: number): string {
  if (flag === "thinBook") return "Thin book";
  if (flag === "marketClosed") return "Market closed";
  return nowRate < 0 ? "Turned negative in the last day" : "Turned positive in the last day";
}

/** A row's warnings as short labels: "Market closed", "Turned negative in the last day", "Thin book". */
export function flagLabels(row: { flags: readonly Flag[]; hourlyRate: number }): string[] {
  return FLAG_ORDER.filter((f) => row.flags.includes(f)).map((f) => flagLabel(f, row.hourlyRate));
}

/** A Cash & carry row's warnings as risk issues: "market closed", "thin book". */
export function carryRiskIssues(row: { flags: readonly Flag[]; hourlyRate: number }): string[] {
  return flagLabels(row).map(lowerFirst);
}

export type CarrySort = { key: CarrySortKey; dir: SortDir };

export const DEFAULT_CARRY_SORT: CarrySort = { key: "recommended", dir: "desc" };

/** The sort menu: each option's key and the direction it sorts in. */
export const CARRY_SORT_OPTIONS: readonly (CarrySort & { label: string })[] = [
  { key: "recommended", dir: "desc", label: "Recommended" },
  { key: "apr", dir: "desc", label: "Funding APR" },
  { key: "roc", dir: "desc", label: "Est. net ROC" },
  { key: "breakEven", dir: "asc", label: "Break-even" },
  { key: "risk", dir: "asc", label: "Risk" },
  { key: "asset", dir: "asc", label: "Market" },
];

/** A column header click: the same column flips direction; another one starts in its menu direction. */
export function nextCarrySort(current: CarrySort, key: Exclude<CarrySortKey, "recommended">): CarrySort {
  if (current.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: CARRY_SORT_OPTIONS.find((o) => o.key === key)!.dir };
}

const CARRY_SOURCE_LABEL: Record<FreshnessSource, string> = {
  market: "Phoenix funding and prices",
  quotes: "Jupiter round-trip quotes",
  history: "Stored funding history",
};

export type CarrySourceState = { source: FreshnessSource; label: string; state: Freshness; updatedAt: number };

/** Each of Cash & carry's sources with data behind the rows (Phoenix's market data, Jupiter's quotes, stored history) and how fresh it is at `nowMs`. */
export function carrySources(freshness: SourceFreshness, nowMs: number): CarrySourceState[] {
  const states = freshnessBySource(freshness, nowMs);
  return (Object.keys(CARRY_SOURCE_LABEL) as FreshnessSource[]).flatMap((source) => {
    const state = states[source];
    const updatedAt = freshness[source];
    return state === null || updatedAt === null ? [] : [{ source, label: CARRY_SOURCE_LABEL[source], state, updatedAt }];
  });
}

// ---------------------------------------------------------------------------
// Stored page state (sessionStorage, src/components/use-session-state.ts)

/**
 * A stored object read back against `defaults`: each field of the stored
 * value's own type (and, for `choices`, one of them) is kept, any other
 * field takes its default. Null unless the stored value is an object.
 */
export function parseStored<T extends Record<string, unknown>>(
  stored: unknown,
  defaults: T,
  choices: { [K in keyof T]?: readonly T[K][] } = {}
): T | null {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return null;
  const source = stored as Record<string, unknown>;
  const out = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof T & string)[]) {
    const value = source[key];
    const allowed = choices[key];
    if (typeof value !== typeof defaults[key] || (allowed && !allowed.includes(value as T[typeof key]))) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    out[key] = value as T[typeof key];
  }
  return out;
}

/** A stored list of strings; null for anything else. */
export function parseStringList(stored: unknown): string[] | null {
  return Array.isArray(stored) && stored.every((s) => typeof s === "string") ? stored : null;
}

/** A stored record of strings by string; null for anything else. */
export function parseStringRecord(stored: unknown): Record<string, string> | null {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return null;
  return Object.values(stored).every((v) => typeof v === "string") ? (stored as Record<string, string>) : null;
}
