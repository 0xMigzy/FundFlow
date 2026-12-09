// Funding-rate history in Turso. The external cron calls /api/cron/snapshot,
// which stores one snapshot per hour; Discover compares now with a day ago.
import type { Client } from "@libsql/client";

import { hourlyRateFromPercent } from "@/lib/math";

const RETENTION_SECONDS = 8 * 24 * 3600;
const HOUR_SECONDS = 3600;

/** CoinGecko's rate (percent per funding interval) and the interval it covers. */
export type SnapshotRow = { venueId: string; symbol: string; fundingRatePercent: number; fundingIntervalHours: number };

/** One stored snapshot: unix seconds and hourly rates (fractions) keyed by snapshotKey(venueId, symbol). */
export type Snapshot = { takenAt: number; hourlyRates: Record<string, number> };

export function snapshotKey(venueId: string, symbol: string): string {
  return `${venueId}|${symbol}`;
}

export async function migrate(db: Client): Promise<void> {
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS funding_snapshots (
        taken_at INTEGER NOT NULL,
        venue_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        funding_rate_percent REAL NOT NULL,
        funding_interval_hours REAL NOT NULL DEFAULT 1,
        PRIMARY KEY (venue_id, symbol, taken_at)
      )`,
      "CREATE INDEX IF NOT EXISTS funding_snapshots_taken_at ON funding_snapshots (taken_at)",
    ],
    "write"
  );
  // Snapshots from before intervals were stored are hourly: every market on
  // the three venues settled hourly then (checked 9 Dec 2026).
  const columns = await db.execute("PRAGMA table_info(funding_snapshots)");
  if (!columns.rows.some((c) => c.name === "funding_interval_hours")) {
    await db.execute("ALTER TABLE funding_snapshots ADD COLUMN funding_interval_hours REAL NOT NULL DEFAULT 1");
  }
}

/** Start of the hour a timestamp falls in, in unix seconds. */
export function hourBucket(atMs: number): number {
  return Math.floor(atMs / 1000 / HOUR_SECONDS) * HOUR_SECONDS;
}

/**
 * Stores the rates under the hour they were taken in (a second run in the same
 * hour replaces the first) and drops snapshots older than 8 days.
 */
export async function recordSnapshot(db: Client, takenAt: number, rows: readonly SnapshotRow[]): Promise<void> {
  await db.batch(
    [
      ...rows.map((r) => ({
        sql: `INSERT OR REPLACE INTO funding_snapshots
                (taken_at, venue_id, symbol, funding_rate_percent, funding_interval_hours) VALUES (?, ?, ?, ?, ?)`,
        args: [takenAt, r.venueId, r.symbol, r.fundingRatePercent, r.fundingIntervalHours],
      })),
      { sql: "DELETE FROM funding_snapshots WHERE taken_at < ?", args: [takenAt - RETENTION_SECONDS] },
    ],
    "write"
  );
}

/**
 * The stored snapshot closest to `target` (unix seconds), if one exists within
 * `toleranceSeconds`, as hourly rates keyed by snapshotKey(venueId, symbol).
 */
export async function snapshotNear(
  db: Client,
  target: number,
  toleranceSeconds: number
): Promise<Snapshot | null> {
  const nearest = await db.execute({
    sql: `SELECT taken_at FROM funding_snapshots WHERE taken_at BETWEEN ? AND ?
          ORDER BY ABS(taken_at - ?) LIMIT 1`,
    args: [target - toleranceSeconds, target + toleranceSeconds, target],
  });
  if (nearest.rows.length === 0) return null;
  const takenAt = Number(nearest.rows[0].taken_at);
  const rows = await db.execute({
    sql: "SELECT venue_id, symbol, funding_rate_percent, funding_interval_hours FROM funding_snapshots WHERE taken_at = ?",
    args: [takenAt],
  });
  const hourlyRates: Record<string, number> = {};
  for (const row of rows.rows) {
    hourlyRates[snapshotKey(String(row.venue_id), String(row.symbol))] = hourlyRateFromPercent(
      Number(row.funding_rate_percent),
      Number(row.funding_interval_hours)
    );
  }
  return { takenAt, hourlyRates };
}
