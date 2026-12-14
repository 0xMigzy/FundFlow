// Overview's featured market and its "markets paying after fees" count: pure
// selection from Earn's rows (/api/earn) and Scan's routes (/api/scan).
import { featuredRow, freshnessBySource, payingRows, type EarnData } from "@/lib/earn-view";
import { HISTORY_HOURS } from "@/lib/history";
import { DEFAULT_SCAN_FILTERS, DEFAULT_SCAN_SORT, defaultSelection, scanRows, type Route, type ScanData } from "@/lib/scan-routes";
import type { ScannerAsset, SpotRow } from "@/lib/scanner-model";

/**
 * Phoenix's market data is too old to feature or count a Cash & carry market
 * from: past freshnessOf's stale window, the same rule as Scan's live status.
 * `checked`: the browser has fetched it since the page loaded (usePolledData's
 * `settled`). Until then it is never called stale: a server render can be
 * handed an older cache entry that the browser's first fetch replaces, and
 * judging that entry would skip Cash & carry while Scan shows it live.
 */
export function phoenixStale(earn: Pick<EarnData, "freshness">, nowMs: number, checked = true): boolean {
  return checked && freshnessBySource(earn.freshness, nowMs).market === "stale";
}

/** The featured Cash & carry market (featuredRow, Scan's first market with an Earn button); null when none pays after fees or Phoenix's data is stale. */
export function featuredCarry(earn: EarnData, nowMs: number, checked = true): SpotRow | null {
  return phoenixStale(earn, nowMs, checked) ? null : featuredRow(earn.rows);
}

/** How many Cash & carry markets pay after fees (payingRows); null while Phoenix's data is stale, so nothing is claimed. */
export function payingCount(earn: EarnData, nowMs: number, checked = true): number | null {
  return phoenixStale(earn, nowMs, checked) ? null : payingRows(earn.rows).length;
}

/** Hours of stored funding behind a Cash & carry row's basis (avgDays × 24, at most HISTORY_HOURS); 0 when it fell back to the current rate. */
export function carryHistoryHours(row: Pick<SpotRow, "avgDays">): number {
  return row.avgDays === null ? 0 : Math.min(Math.round(row.avgDays * 24), HISTORY_HOURS);
}

/** A perp-to-perp route as Overview features it: small enough to send from the server. */
export type FeaturedRoute = {
  /** ScanMarket.key: Scan's `route` link parameter. */
  marketKey: string;
  asset: ScannerAsset;
  longVenue: string;
  shortVenue: string;
  route: Route;
  /** The thinner leg's hours of stored funding. */
  historyHours: number;
};

/**
 * The top of Scan's perp-to-perp default ranking (every venue, default filters
 * and sort: hedgeable routes only, outliers hidden, Gross APR at least
 * SCAN_MIN_GROSS_APR); when none reaches that minimum, the top route with any
 * positive Gross APR under the same rules. Null when there's neither.
 */
export function featuredRoute(scan: Pick<ScanData, "venues" | "markets">): FeaturedRoute | null {
  const input = { selection: defaultSelection(scan.venues), sort: DEFAULT_SCAN_SORT };
  const top =
    scanRows(scan.markets, { ...input, filters: DEFAULT_SCAN_FILTERS })[0] ??
    // Number.MIN_VALUE: scanRows keeps grossApr >= minApr, so this keeps every positive Gross APR.
    scanRows(scan.markets, { ...input, filters: { ...DEFAULT_SCAN_FILTERS, minApr: Number.MIN_VALUE } })[0];
  if (!top) return null;
  const { market, best: route } = top;
  const long = market.legs[route.long];
  const short = market.legs[route.short];
  const venueName = (id: string) => scan.venues.find((v) => v.id === id)?.name ?? id;
  return {
    marketKey: market.key,
    asset: market.asset,
    longVenue: venueName(long.venueId),
    shortVenue: venueName(short.venueId),
    route,
    historyHours: Math.min(long.historyHours, short.historyHours),
  };
}

/** Scan's perp-to-perp tab with this route's market expanded. */
export const routeHref = (marketKey: string) => `/scan?tab=perp&route=${encodeURIComponent(marketKey)}`;

/** What Overview's featured card shows. */
export type Featured =
  | { kind: "carry"; row: SpotRow; fetchedAt: number }
  | { kind: "perp"; route: FeaturedRoute; fetchedAt: number }
  | { kind: "none"; fetchedAt: number };

/**
 * The featured market: (A) the best Cash & carry market paying after fees on
 * fresh Phoenix data; else (B) the best perp-to-perp route (featuredRoute);
 * else (C) none; stale Phoenix data falls back quietly (phoenixStale,
 * `checked`). Null while it can't be told yet: no Cash & carry market and
 * no Scan data, or no route and no Earn data (so "nothing pays" is never
 * claimed without both).
 */
export function pickFeatured(earn: EarnData | null, scan: ScanData | null, nowMs: number, checked = true): Featured | null {
  const row = earn ? featuredCarry(earn, nowMs, checked) : null;
  if (earn && row) return { kind: "carry", row, fetchedAt: earn.fetchedAt };
  if (!scan) return null;
  const route = featuredRoute(scan);
  if (route) return { kind: "perp", route, fetchedAt: scan.fetchedAt };
  return earn ? { kind: "none", fetchedAt: scan.fetchedAt } : null;
}
