// Funding interval per market, stored in Turso (table funding_intervals).
// Phoenix sets it per market; the hourly cron reads it from Phoenix's market
// list. Pacifica and BULK use one interval per venue. See src/lib/venues.ts.
import type { Client } from "@libsql/client";
import { z } from "zod";

import type { PerpTicker } from "@/lib/coingecko";
import { historyKey, venueById } from "@/lib/venues";

export const PHOENIX_MARKETS_URL = "https://perp-api.phoenix.trade/exchange/markets";
const HOUR = 3600;

/** CoinGecko upper-cases Phoenix symbols (Phoenix kBONK is CoinGecko KBONK), so intervals match on upper case. */
const intervalKey = (venueId: string, symbol: string) => historyKey(venueId, symbol.toUpperCase());

/** A CoinGecko ticker with the hours its funding rate covers. */
export type IntervalTicker = PerpTicker & { fundingIntervalHours: number };

const phoenixMarketsSchema = z.array(z.object({ symbol: z.string(), fundingIntervalSeconds: z.number() }));

/** Phoenix's market list → funding interval in hours per symbol; markets without a positive interval are left out. */
export function parsePhoenixFundingIntervals(json: unknown): Record<string, number> {
  const intervals: Record<string, number> = {};
  for (const m of phoenixMarketsSchema.parse(json)) {
    if (Number.isFinite(m.fundingIntervalSeconds) && m.fundingIntervalSeconds > 0) {
      intervals[m.symbol] = m.fundingIntervalSeconds / HOUR;
    }
  }
  return intervals;
}

export async function fetchPhoenixFundingIntervals(): Promise<Record<string, number>> {
  const res = await fetch(PHOENIX_MARKETS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Phoenix markets returned ${res.status}`);
  return parsePhoenixFundingIntervals(await res.json());
}

export async function migrateFundingIntervals(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS funding_intervals (
    venue_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    interval_hours REAL NOT NULL,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (venue_id, symbol)
  )`);
}

/** Stores one venue's intervals by symbol; `checkedAt` in unix seconds. */
export async function saveFundingIntervals(
  db: Client,
  venueId: string,
  intervals: Record<string, number>,
  checkedAt: number
): Promise<void> {
  await db.batch(
    Object.entries(intervals).map(([symbol, hours]) => ({
      sql: "INSERT OR REPLACE INTO funding_intervals (venue_id, symbol, interval_hours, checked_at) VALUES (?, ?, ?, ?)",
      args: [venueId, symbol, hours, checkedAt],
    })),
    "write"
  );
}

/** Stored intervals in hours, keyed by venue and upper-case symbol. */
export async function loadFundingIntervals(db: Client): Promise<Record<string, number>> {
  const rows = await db.execute("SELECT venue_id, symbol, interval_hours FROM funding_intervals");
  const intervals: Record<string, number> = {};
  for (const r of rows.rows) intervals[intervalKey(String(r.venue_id), String(r.symbol))] = Number(r.interval_hours);
  return intervals;
}

/**
 * Tickers on FundFlow's venues with their funding interval: the venue's own,
 * or the stored per-market one (Phoenix). A market whose interval isn't
 * stored yet is left out rather than assumed hourly.
 */
export function withFundingIntervals(
  tickers: readonly PerpTicker[],
  stored: Record<string, number>
): IntervalTicker[] {
  const out: IntervalTicker[] = [];
  for (const t of tickers) {
    const venue = venueById(t.venueId);
    if (!venue) continue;
    const hours = venue.fundingIntervalHours ?? stored[intervalKey(t.venueId, t.symbol)];
    if (hours !== undefined) out.push({ ...t, fundingIntervalHours: hours });
  }
  return out;
}
