import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dayAgoRates, loadDayAgo } from "./day-ago";
import { migrateHistory, saveHistory } from "./history";
import { hourBucket, migrate, recordSnapshot } from "./snapshot-store";

const HOUR = 3600;
const NOW_HOUR = hourBucket(Date.UTC(2026, 11, 10, 11, 0));
const NOW = NOW_HOUR + 20 * 60; // 11:20 UTC

describe("dayAgoRates", () => {
  const snapshot = (hoursAgo: number) => ({ takenAt: NOW_HOUR - hoursAgo * HOUR, hourlyRates: { "phoenix|SOL": 0.00005, "bulk|ETH-USD": 0.00002 } });

  it("prefers the venue's own rate from 24 hours ago over a snapshot", () => {
    const rates = dayAgoRates({ nowSeconds: NOW, venue: { "phoenix|SOL": { hour: NOW_HOUR - 24 * HOUR, ratePerHour: 0.00001 } }, snapshot: snapshot(21) });
    expect(rates["phoenix|SOL"]).toEqual({ hourlyRate: 0.00001, hoursAgo: 24, source: "venue" });
    // A market without venue history falls back to the snapshot and says how old it is.
    expect(rates["bulk|ETH-USD"]).toEqual({ hourlyRate: 0.00002, hoursAgo: 21, source: "snapshot" });
  });

  it("only uses snapshots 20 to 28 hours old", () => {
    expect(dayAgoRates({ nowSeconds: NOW, venue: {}, snapshot: snapshot(19) })).toEqual({});
    expect(dayAgoRates({ nowSeconds: NOW, venue: {}, snapshot: snapshot(29) })).toEqual({});
    expect(Object.keys(dayAgoRates({ nowSeconds: NOW, venue: {}, snapshot: snapshot(28) }))).toHaveLength(2);
  });

  it("leaves out markets with neither", () => {
    expect(dayAgoRates({ nowSeconds: NOW, venue: {}, snapshot: null })).toEqual({});
  });
});

describe("loadDayAgo", () => {
  let db: Client;
  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await Promise.all([migrate(db), migrateHistory(db)]);
  });
  afterEach(() => db.close());

  it("reads venue history around 24 hours ago and the snapshot nearest it, even with no snapshot in between", async () => {
    await saveHistory(db, "phoenix", "SOL", [
      { hour: NOW_HOUR - 25 * HOUR, ratePerHour: 0.00003 },
      { hour: NOW_HOUR - 24 * HOUR, ratePerHour: 0.00001 },
      { hour: NOW_HOUR - 2 * HOUR, ratePerHour: 0.00009 },
    ]);
    await recordSnapshot(db, NOW_HOUR - 22 * HOUR, [{ venueId: "bulk", symbol: "ETH-USD", fundingRatePercent: 0.002, fundingIntervalHours: 1 }]);
    const rates = await loadDayAgo(db, NOW);
    expect(rates["phoenix|SOL"]).toEqual({ hourlyRate: 0.00001, hoursAgo: 24, source: "venue" });
    expect(rates["bulk|ETH-USD"]).toMatchObject({ hoursAgo: 22, source: "snapshot" });
    expect(rates["bulk|ETH-USD"].hourlyRate).toBeCloseTo(0.00002, 12);
  });

  it("is empty before the cron has created its tables", async () => {
    const empty = createClient({ url: ":memory:" });
    expect(await loadDayAgo(empty, NOW)).toEqual({});
    empty.close();
  });
});
