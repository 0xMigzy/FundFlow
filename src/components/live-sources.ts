// Each page's data sources for LiveStatus (src/components/live-status.tsx):
// which sources a page depends on, and how fresh each is at a given time.
import type { LiveSource } from "@/components/live-status";
import { carrySources, venueFreshness } from "@/components/scan/figures";
import { freshnessOf, type SourceFreshness } from "@/lib/earn-view";
import { formatAge, formatInteger, secondsSince } from "@/lib/math";
import type { ScanVenue } from "@/lib/scan-routes";

const updated = (atMs: number, nowMs: number) => `Updated ${formatAge(secondsSince(atMs, nowMs))} ago`;

/** Sources not yet checked on this client: LiveStatus shows "Loading…" instead of states computed against an out-of-date payload. */
export function pendingSources(sources: readonly LiveSource[]): LiveSource[] {
  return sources.map((s) => ({ name: s.name, state: null }));
}

/** Perp to perp's sources: every tracked venue, the ones not live first (venueFreshness's order), each with why. */
export function venueLiveSources(venues: readonly ScanVenue[], nowMs: number): LiveSource[] {
  const { issues } = venueFreshness(venues, nowMs);
  const flagged = new Set(issues.map((i) => i.venue.id));
  return [
    ...issues.map((i) => ({ name: i.venue.name, state: i.state, detail: i.reason })),
    ...venues
      .filter((v) => !flagged.has(v.id))
      .map((v) => ({
        name: v.name,
        state: "live" as const,
        detail: `${updated(v.fetchedAt ?? nowMs, nowMs)} · ${formatInteger(v.markets)} ${v.markets === 1 ? "market" : "markets"}`,
      })),
  ];
}

/** Cash & carry's (and Earn's) sources: Phoenix's funding and prices, Jupiter's quotes and the stored history, each when it has data behind the rows. */
export function carryLiveSources(freshness: SourceFreshness, nowMs: number): LiveSource[] {
  return carrySources(freshness, nowMs).map((s) => ({ name: s.label, state: s.state, detail: updated(s.updatedAt, nowMs) }));
}

/**
 * Portfolio's sources, both read on each /api/portfolio request (`asOfMs`,
 * null until one succeeds; `failed` when the first one didn't), expected once
 * per refresh.
 */
export function portfolioLiveSources(asOfMs: number | null, failed: boolean, nowMs: number, refreshMs: number): LiveSource[] {
  const state = asOfMs !== null ? freshnessOf(nowMs - asOfMs, refreshMs) : failed ? "noData" : null;
  const detail = asOfMs !== null ? updated(asOfMs, nowMs) : failed ? "Couldn't load" : undefined;
  return [
    { name: "Phoenix account and funding", state, detail },
    { name: "Jupiter spot prices", state, detail },
  ];
}
