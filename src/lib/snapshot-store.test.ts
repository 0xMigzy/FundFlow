import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hourBucket, hourCompleted, markHourCompleted, migrate, recordCronCall, recordSnapshot, snapshotHealth, snapshotKey, snapshotNear } from "./snapshot-store";

const HOUR = 3600;
const DAY = 24 * HOUR;
const NOW = hourBucket(Date.UTC(2026, 11, 8, 19, 42));

const row = (venueId: string, symbol: string, fundingRatePercent: number, fundingIntervalHours = 1) => ({
  venueId,
  symbol,
  fundingRatePercent,
  fundingIntervalHours,
});

let db: Client;

beforeEach(async () => {
  db = createClient({ url: ":memory:" });
  await migrate(db);
});

afterEach(() => db.close());

describe("snapshot store", () => {
  it("buckets timestamps to the start of the hour", () => {
    expect(hourBucket(Date.UTC(2026, 11, 8, 19, 42, 10))).toBe(Date.UTC(2026, 11, 8, 19) / 1000);
  });

  it("returns the snapshot nearest a day ago as hourly rates, keyed by venue and symbol", async () => {
    await recordSnapshot(db, NOW - DAY - 2 * HOUR, [row("phoenix", "JUP", 0.001)]);
    await recordSnapshot(db, NOW - DAY + HOUR, [row("phoenix", "JUP", 0.002)]);
    await recordSnapshot(db, NOW, [row("phoenix", "JUP", 0.009)]);

    const snap = await snapshotNear(db, NOW - DAY, 2 * HOUR);
    expect(snap?.takenAt).toBe(NOW - DAY + HOUR);
    expect(snap?.hourlyRates[snapshotKey("phoenix", "JUP")]).toBeCloseTo(0.00002, 15);
  });

  it("converts each rate with the funding interval stored beside it", async () => {
    await recordSnapshot(db, NOW, [row("phoenix", "GOLD", 0.008, 8), row("phoenix", "SOL", 0.008, 1)]);
    const snap = await snapshotNear(db, NOW, 0);
    expect(snap?.hourlyRates[snapshotKey("phoenix", "GOLD")]).toBeCloseTo(0.00001, 15);
    expect(snap?.hourlyRates[snapshotKey("phoenix", "SOL")]).toBeCloseTo(0.00008, 15);
  });

  it("adds the interval column to a table from before intervals were stored, reading old rows as hourly", async () => {
    const old = createClient({ url: ":memory:" });
    await old.execute(`CREATE TABLE funding_snapshots (
      taken_at INTEGER NOT NULL, venue_id TEXT NOT NULL, symbol TEXT NOT NULL,
      funding_rate_percent REAL NOT NULL, PRIMARY KEY (venue_id, symbol, taken_at))`);
    await old.execute({
      sql: "INSERT INTO funding_snapshots VALUES (?, 'phoenix', 'SOL', 0.004)",
      args: [NOW],
    });
    await migrate(old);
    await migrate(old);
    expect((await snapshotNear(old, NOW, 0))?.hourlyRates[snapshotKey("phoenix", "SOL")]).toBeCloseTo(0.00004, 15);
    old.close();
  });

  it("returns null when no snapshot is within the tolerance", async () => {
    await recordSnapshot(db, NOW, [row("bulk", "SOL-USD", 0.001)]);
    expect(await snapshotNear(db, NOW - DAY, 2 * HOUR)).toBeNull();
  });

  it("replaces a second run in the same hour instead of duplicating it", async () => {
    await recordSnapshot(db, NOW, [row("bulk", "SOL-USD", 0.001)]);
    await recordSnapshot(db, NOW, [row("bulk", "SOL-USD", 0.003)]);
    const count = await db.execute("SELECT COUNT(*) AS n FROM funding_snapshots");
    expect(Number(count.rows[0].n)).toBe(1);
    expect((await snapshotNear(db, NOW, 0))?.hourlyRates[snapshotKey("bulk", "SOL-USD")]).toBeCloseTo(0.00003, 15);
  });

  it("drops snapshots older than eight days", async () => {
    await recordSnapshot(db, NOW - 9 * DAY, [row("phoenix", "SOL", 0.001)]);
    await recordSnapshot(db, NOW, [row("phoenix", "SOL", 0.001)]);
    expect(await snapshotNear(db, NOW - 9 * DAY, HOUR)).toBeNull();
  });
});

describe("cron runs", () => {
  it("skips an hour once a run has completed it, and not the next hour", async () => {
    expect(await hourCompleted(db, NOW)).toBe(false);
    await markHourCompleted(db, NOW, NOW + 600);
    await markHourCompleted(db, NOW, NOW + 2_400); // the backup finishing the same hour again
    expect(await hourCompleted(db, NOW)).toBe(true);
    expect(await hourCompleted(db, NOW + HOUR)).toBe(false);
    const rows = await db.execute("SELECT COUNT(*) AS n FROM cron_runs");
    expect(Number(rows.rows[0].n)).toBe(1);
  });

  it("logs each call with its caller and outcome, keeping eight days", async () => {
    await recordCronCall(db, { calledAt: NOW - 9 * DAY, hour: NOW - 9 * DAY, caller: "old", outcome: "completed", detail: null });
    await recordCronCall(db, { calledAt: NOW + 1, hour: NOW, caller: "Mozilla/5.0 (compatible; cron-job.org)", outcome: "started", detail: null });
    await recordCronCall(db, { calledAt: NOW + 90, hour: NOW, caller: "Mozilla/5.0 (compatible; cron-job.org)", outcome: "failed", detail: "x".repeat(900) });
    const rows = await db.execute("SELECT caller, outcome, LENGTH(detail) AS len FROM cron_calls ORDER BY called_at");
    expect(rows.rows.map((r) => [r.outcome, r.len])).toEqual([
      ["started", null],
      ["failed", 500],
    ]);
  });
});

describe("snapshot health", () => {
  it("reports the last snapshot and how many of the last 24 hours have one", async () => {
    for (const hoursAgo of [0, 1, 5, 23, 24, 30]) await recordSnapshot(db, NOW - hoursAgo * HOUR, [row("phoenix", "SOL", 0.001)]);
    // Now is 42 minutes into the hour NOW: hours NOW − 23h … NOW count, so 24h and 30h ago don't.
    expect(await snapshotHealth(db, NOW + 42 * 60)).toEqual({ lastTakenAt: NOW, hoursLast24h: 4 });
  });

  it("has no last snapshot on an empty table", async () => {
    expect(await snapshotHealth(db, NOW)).toEqual({ lastTakenAt: null, hoursLast24h: 0 });
  });
});
