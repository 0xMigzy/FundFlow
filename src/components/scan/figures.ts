// Scan's labels and per-view figures. Rates and spreads come from
// src/lib/scan-routes.ts; everything here is wording, counts and freshness.
import type { Benchmark } from "@/lib/benchmark";
import { freshnessOf, type Freshness } from "@/lib/earn-view";
import { LASTING_BAND, PHOENIX_ONLY_RATIO } from "@/lib/hedge-checks";
import { formatAge, formatInteger, fundingAprFromHourlyRate, secondsSince } from "@/lib/math";
import type { RouteType, RouteWarning, ScanSortKey, ScanVenue } from "@/lib/scan-routes";

export type CriticalWarning = Exclude<RouteWarning, "limitedHistory">;

/** The warnings a row shows, as plain text; limited history shows in the Risk column instead (Limited data). */
export const CRITICAL_WARNINGS: readonly CriticalWarning[] = ["marketClosed", "fundingFlipped", "lowLiquidity", "staleData"];

export const WARNING_LABEL: Record<CriticalWarning, string> = {
  marketClosed: "Market closed",
  fundingFlipped: "Funding flipped",
  lowLiquidity: "Low liquidity",
  staleData: "Stale data",
};

export const SORT_OPTIONS: readonly { key: ScanSortKey; label: string }[] = [
  { key: "spread", label: "Best eligible funding spread" },
  { key: "aprDesc", label: "Highest Gross APR" },
  { key: "aprAsc", label: "Lowest Gross APR" },
  { key: "risk", label: "Lowest risk" },
  { key: "liquidity", label: "Highest liquidity" },
  { key: "openInterest", label: "Highest open interest" },
  { key: "volume", label: "Highest 24h volume" },
  { key: "asset", label: "Asset name" },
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
