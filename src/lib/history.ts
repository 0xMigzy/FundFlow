// Hourly funding history of every Phoenix market, cached in Turso (table
// funding_history). Phoenix publishes it; the hourly cron tops it up from its
// API. Source: src/lib/venues.ts.
import type { Client } from "@libsql/client";
import { z } from "zod";

import { hourlyRateFromPercent } from "@/lib/math";
import { historyKey, phoenixSymbol } from "@/lib/venues";

const HOUR = 3600;
/** The window grades look at: 7 days of hours. */
export const HISTORY_HOURS = 168;
/** Hours that must be present in that window; a few may be missing, none are filled in. */
export const HISTORY_MIN_HOURS = 160;
const RETENTION_SECONDS = 8 * 24 * HOUR;

export type HistoryPoint = { hour: number; ratePerHour: number };

const toHour = (unixSeconds: number) => Math.floor(unixSeconds / HOUR) * HOUR;

// ---------------------------------------------------------------------------
// Venue responses

const phoenixSchema = z.object({
  rates: z.array(z.object({ timestamp: z.union([z.number(), z.string()]), fundingRatePercentage: z.string() })),
});

/** Phoenix: percent per settlement, spread over the market's funding interval; timestamps in unix seconds (or ISO, as documented). */
export function parsePhoenixRates(json: unknown, intervalHours: number): HistoryPoint[] {
  return phoenixSchema.parse(json).rates.map((r) => ({
    hour: toHour(typeof r.timestamp === "number" ? r.timestamp : Date.parse(r.timestamp) / 1000),
    ratePerHour: hourlyRateFromPercent(Number(r.fundingRatePercentage), intervalHours),
  }));
}

/** Phoenix answered with an error status; `retryAfterSeconds` from its Retry-After header. */
export class HistoryHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterSeconds: number | null
  ) {
    super(`Phoenix history returned ${status}`);
  }
}

/** Funding history for one Phoenix market since `sinceHour` (unix seconds), straight from Phoenix. */
export async function fetchPhoenixHistory(coingeckoSymbol: string, sinceHour: number, intervalHours: number): Promise<HistoryPoint[]> {
  const url = `https://perp-api.phoenix.trade/v1/funding/${encodeURIComponent(phoenixSymbol(coingeckoSymbol))}/rates?startTime=${sinceHour * 1000}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    const retryAfter = Number(res.headers.get("retry-after"));
    throw new HistoryHttpError(res.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null);
  }
  return parsePhoenixRates(await res.json(), intervalHours);
}

// ---------------------------------------------------------------------------
// Window

/**
 * Rates for the 168 hours up to and including `currentHour`, oldest first, or
 * null until history reaches back 7 days with at least HISTORY_MIN_HOURS hours.
 * Missing hours are left out, never filled in.
 */
export function weekFrom(points: readonly HistoryPoint[], currentHour: number): number[] | null {
  const start = currentHour - (HISTORY_HOURS - 1) * HOUR;
  const inWindow = new Map<number, number>();
  for (const p of points) if (p.hour >= start && p.hour <= currentHour) inWindow.set(p.hour, p.ratePerHour);
  if (inWindow.size < HISTORY_MIN_HOURS || !inWindow.has(start)) return null;
  return [...inWindow.entries()].sort((a, b) => a[0] - b[0]).map(([, rate]) => rate);
}

// ---------------------------------------------------------------------------
// Store

export async function migrateHistory(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS funding_history (
    venue_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    hour INTEGER NOT NULL,
    rate_per_hour REAL NOT NULL,
    PRIMARY KEY (venue_id, symbol, hour)
  )`);
}

/** Stores points (a repeated hour replaces the stored one) and drops history older than 8 days. */
export async function saveHistory(db: Client, venueId: string, symbol: string, points: readonly HistoryPoint[]): Promise<void> {
  const newest = Math.max(...points.map((p) => p.hour), 0);
  await db.batch(
    [
      ...points.map((p) => ({
        sql: "INSERT OR REPLACE INTO funding_history (venue_id, symbol, hour, rate_per_hour) VALUES (?, ?, ?, ?)",
        args: [venueId, symbol, p.hour, p.ratePerHour],
      })),
      { sql: "DELETE FROM funding_history WHERE hour < ?", args: [newest - RETENTION_SECONDS] },
    ],
    "write"
  );
}

/** Newest stored hour per market, keyed by historyKey. */
export async function latestHours(db: Client): Promise<Record<string, number>> {
  const rows = await db.execute("SELECT venue_id, symbol, MAX(hour) AS hour FROM funding_history GROUP BY venue_id, symbol");
  return Object.fromEntries(rows.rows.map((r) => [historyKey(String(r.venue_id), String(r.symbol)), Number(r.hour)]));
}

async function loadPoints(db: Client, currentHour: number): Promise<Map<string, HistoryPoint[]>> {
  const rows = await db.execute({
    sql: "SELECT venue_id, symbol, hour, rate_per_hour FROM funding_history WHERE hour > ? ORDER BY hour",
    args: [currentHour - HISTORY_HOURS * HOUR],
  });
  const points = new Map<string, HistoryPoint[]>();
  for (const r of rows.rows) {
    const key = historyKey(String(r.venue_id), String(r.symbol));
    const list = points.get(key) ?? [];
    list.push({ hour: Number(r.hour), ratePerHour: Number(r.rate_per_hour) });
    points.set(key, list);
  }
  return points;
}

/** Every stored market's last 7 days (see weekFrom), keyed by historyKey; null while still building. */
export async function loadWeeks(db: Client, currentHour: number): Promise<Record<string, number[] | null>> {
  const points = await loadPoints(db, currentHour);
  return Object.fromEntries([...points].map(([key, list]) => [key, weekFrom(list, currentHour)]));
}
