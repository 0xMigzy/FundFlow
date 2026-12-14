// Funding-rate history in Turso. The external cron calls /api/cron/snapshot,
// which stores one snapshot per hour; "Funding flipped" compares now with a day ago.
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

// ---------------------------------------------------------------------------
// Cron runs: two schedulers (a crontab on FundFlow's server, GitHub Actions as a backup) call the
// snapshot route; the first run that completes an hour records it, later calls
// in that hour skip. Every write is keyed by the hour anyway, so a rerun only
// costs time, never duplicates.

export async function migrateCronRuns(db: Client): Promise<void> {
  await db.execute("CREATE TABLE IF NOT EXISTS cron_runs (hour INTEGER PRIMARY KEY, finished_at INTEGER NOT NULL)");
}

/** Whether a run already completed the hour starting at `hour` (unix seconds). */
export async function hourCompleted(db: Client, hour: number): Promise<boolean> {
  await migrateCronRuns(db);
  const rows = await db.execute({ sql: "SELECT 1 FROM cron_runs WHERE hour = ? LIMIT 1", args: [hour] });
  return rows.rows.length > 0;
}

/** Records that the hour's snapshot, history and other venues' rates are stored; keeps 8 days. */
export async function markHourCompleted(db: Client, hour: number, finishedAt: number): Promise<void> {
  await migrateCronRuns(db);
  await db.batch(
    [
      { sql: "INSERT OR REPLACE INTO cron_runs (hour, finished_at) VALUES (?, ?)", args: [hour, finishedAt] },
      { sql: "DELETE FROM cron_runs WHERE hour < ?", args: [hour - RETENTION_SECONDS] },
    ],
    "write"
  );
}

/**
 * Every authorised call to the snapshot route and how it ended, so a missed
 * hour can be traced to its scheduler without Vercel's short log retention:
 * `caller` is the request's User-Agent (curl for the crontab and GitHub's backup),
 * `outcome` "started" | "skipped" | "completed" | "failed". Keeps 8 days.
 */
export type CronCall = { calledAt: number; hour: number; caller: string; outcome: "started" | "skipped" | "completed" | "failed"; detail: string | null };

export async function recordCronCall(db: Client, call: CronCall): Promise<void> {
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS cron_calls (
        called_at INTEGER NOT NULL,
        hour INTEGER NOT NULL,
        caller TEXT NOT NULL,
        outcome TEXT NOT NULL,
        detail TEXT
      )`,
      {
        sql: "INSERT INTO cron_calls (called_at, hour, caller, outcome, detail) VALUES (?, ?, ?, ?, ?)",
        args: [call.calledAt, call.hour, call.caller.slice(0, 120), call.outcome, call.detail === null ? null : call.detail.slice(0, 500)],
      },
      { sql: "DELETE FROM cron_calls WHERE called_at < ?", args: [call.calledAt - RETENTION_SECONDS] },
    ],
    "write"
  );
}

/** The newest stored snapshot hour, and how many of the 24 hours up to now have one. */
export type SnapshotHealth = { lastTakenAt: number | null; hoursLast24h: number };

export async function snapshotHealth(db: Client, nowSeconds: number): Promise<SnapshotHealth> {
  const rows = await db.execute({
    sql: `SELECT MAX(taken_at) AS last,
                 (SELECT COUNT(DISTINCT taken_at) FROM funding_snapshots WHERE taken_at > ?) AS recent
          FROM funding_snapshots`,
    args: [hourBucket(nowSeconds * 1000) - 24 * HOUR_SECONDS],
  });
  const row = rows.rows[0];
  return { lastTakenAt: row?.last == null ? null : Number(row.last), hoursLast24h: Number(row?.recent ?? 0) };
}
