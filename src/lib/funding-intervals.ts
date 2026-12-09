// Funding interval per market, stored in Turso (table funding_intervals).
// Venues with one interval say so in src/lib/venues.ts; for the rest the
// hourly cron reads every market's interval (and, where set per market, its
// taker fee) from the venue's API (src/lib/venue-intervals.ts).
import type { Client } from "@libsql/client";

import type { PerpTicker } from "@/lib/coingecko";
import type { MarketInterval, MarketIntervals } from "@/lib/venue-intervals";
import { historyKey, venueById, type Venue } from "@/lib/venues";

/** Venues and CoinGecko differ in case (kBONK vs KBONK, BTC_USDT_Perp vs BTC_USDT_PERP), so intervals match on upper case. */
export const intervalKey = (venueId: string, symbol: string) => historyKey(venueId, symbol.toUpperCase());

/** Stored intervals by intervalKey, and the venues they were read for. */
export type StoredIntervals = { markets: Record<string, MarketInterval>; venues: ReadonlySet<string> };

export const NO_INTERVALS: StoredIntervals = { markets: {}, venues: new Set() };

/** A CoinGecko ticker with the hours its funding rate covers and the taker fee its market charges. */
export type IntervalTicker = PerpTicker & { fundingIntervalHours: number; takerFeeBps: number };

export async function migrateFundingIntervals(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS funding_intervals (
    venue_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    interval_hours REAL NOT NULL,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (venue_id, symbol)
  )`);
  const columns = await db.execute("PRAGMA table_info(funding_intervals)");
  if (!columns.rows.some((c) => c.name === "taker_fee_bps")) {
    await db.execute("ALTER TABLE funding_intervals ADD COLUMN taker_fee_bps REAL");
  }
}

/** Replaces one venue's intervals (markets it no longer lists disappear); `checkedAt` in unix seconds. */
export async function saveFundingIntervals(db: Client, venueId: string, intervals: MarketIntervals, checkedAt: number): Promise<void> {
  const rows = Object.entries(intervals);
  for (let i = 0; i === 0 || i < rows.length; i += 400) {
    await db.batch(
      [
        ...(i === 0 ? [{ sql: "DELETE FROM funding_intervals WHERE venue_id = ?", args: [venueId] }] : []),
        ...rows.slice(i, i + 400).map(([symbol, m]) => ({
          sql: "INSERT OR REPLACE INTO funding_intervals (venue_id, symbol, interval_hours, checked_at, taker_fee_bps) VALUES (?, ?, ?, ?, ?)",
          args: [venueId, symbol, m.hours, checkedAt, m.takerFeeBps ?? null],
        })),
      ],
      "write"
    );
    if (rows.length === 0) break;
  }
}

export async function loadFundingIntervals(db: Client): Promise<StoredIntervals> {
  const rows = await db.execute("SELECT venue_id, symbol, interval_hours, taker_fee_bps FROM funding_intervals");
  const markets: Record<string, MarketInterval> = {};
  const venues = new Set<string>();
  for (const r of rows.rows) {
    const fee = r.taker_fee_bps === null ? undefined : Number(r.taker_fee_bps);
    markets[intervalKey(String(r.venue_id), String(r.symbol))] = { hours: Number(r.interval_hours), ...(fee === undefined ? {} : { takerFeeBps: fee }) };
    venues.add(String(r.venue_id));
  }
  return { markets, venues };
}

/**
 * A market's verified interval and taker fee: the venue's own interval, or the
 * stored per-market one (with the venue's default for markets its list leaves
 * out, once the list has been read). Null when unverified: such markets are
 * never ranked.
 */
export function intervalFor(venue: Venue, symbol: string, stored: StoredIntervals): { hours: number; takerFeeBps: number } | null {
  if (venue.feeUnverified?.(symbol)) return null;
  const spec = venue.interval;
  if (spec.kind === "unverified") return null;
  if (spec.kind === "fixed") return { hours: spec.hours, takerFeeBps: venue.takerFeeBps };
  const market = stored.markets[intervalKey(venue.id, venue.intervalSymbol?.(symbol) ?? symbol)];
  if (market) return { hours: market.hours, takerFeeBps: market.takerFeeBps ?? venue.takerFeeBps };
  if (spec.defaultHours !== undefined && stored.venues.has(venue.id)) return { hours: spec.defaultHours, takerFeeBps: venue.takerFeeBps };
  return null;
}

/** Tickers on FundFlow's venues with a verified interval; the rest are left out rather than assumed. */
export function withFundingIntervals(tickers: readonly PerpTicker[], stored: StoredIntervals): IntervalTicker[] {
  const out: IntervalTicker[] = [];
  for (const t of tickers) {
    const venue = venueById(t.venueId);
    const interval = venue && intervalFor(venue, t.symbol, stored);
    if (interval) out.push({ ...t, fundingIntervalHours: interval.hours, takerFeeBps: interval.takerFeeBps });
  }
  return out;
}
