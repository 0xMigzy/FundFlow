// Funding-rate history in Turso. The external cron calls /api/cron/snapshot,
// which stores one snapshot per hour; Discover compares now with a day ago.
import type { Client } from "@libsql/client";

const RETENTION_SECONDS = 8 * 24 * 3600;
const HOUR_SECONDS = 3600;

export type SnapshotRow = { venueId: string; symbol: string; fundingRatePercent: number };

/** One stored snapshot: unix seconds and rates keyed by snapshotKey(venueId, symbol). */
export type Snapshot = { takenAt: number; rates: Record<string, number> };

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
        PRIMARY KEY (venue_id, symbol, taken_at)
      )`,
      "CREATE INDEX IF NOT EXISTS funding_snapshots_taken_at ON funding_snapshots (taken_at)",
    ],
    "write"
  );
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
        sql: "INSERT OR REPLACE INTO funding_snapshots (taken_at, venue_id, symbol, funding_rate_percent) VALUES (?, ?, ?, ?)",
        args: [takenAt, r.venueId, r.symbol, r.fundingRatePercent],
      })),
      { sql: "DELETE FROM funding_snapshots WHERE taken_at < ?", args: [takenAt - RETENTION_SECONDS] },
    ],
    "write"
  );
}

/**
 * The stored snapshot closest to `target` (unix seconds), if one exists within
 * `toleranceSeconds`. Rates are keyed by snapshotKey(venueId, symbol).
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
    sql: "SELECT venue_id, symbol, funding_rate_percent FROM funding_snapshots WHERE taken_at = ?",
    args: [takenAt],
  });
  const rates: Record<string, number> = {};
  for (const row of rows.rows) {
    rates[snapshotKey(String(row.venue_id), String(row.symbol))] = Number(row.funding_rate_percent);
  }
  return { takenAt, rates };
}
