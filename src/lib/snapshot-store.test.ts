import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hourBucket, migrate, recordSnapshot, snapshotKey, snapshotNear } from "./snapshot-store";

const HOUR = 3600;
const DAY = 24 * HOUR;
const NOW = hourBucket(Date.UTC(2026, 11, 8, 19, 42));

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

  it("returns the snapshot nearest a day ago, keyed by venue and symbol", async () => {
    await recordSnapshot(db, NOW - DAY - 2 * HOUR, [{ venueId: "phoenix", symbol: "JUP", fundingRatePercent: 0.001 }]);
    await recordSnapshot(db, NOW - DAY + HOUR, [{ venueId: "phoenix", symbol: "JUP", fundingRatePercent: 0.002 }]);
    await recordSnapshot(db, NOW, [{ venueId: "phoenix", symbol: "JUP", fundingRatePercent: 0.009 }]);

    const snap = await snapshotNear(db, NOW - DAY, 2 * HOUR);
    expect(snap?.takenAt).toBe(NOW - DAY + HOUR);
    expect(snap?.rates[snapshotKey("phoenix", "JUP")]).toBe(0.002);
  });

  it("returns null when no snapshot is within the tolerance", async () => {
    await recordSnapshot(db, NOW, [{ venueId: "bulk", symbol: "SOL-USD", fundingRatePercent: 0.001 }]);
    expect(await snapshotNear(db, NOW - DAY, 2 * HOUR)).toBeNull();
  });

  it("replaces a second run in the same hour instead of duplicating it", async () => {
    await recordSnapshot(db, NOW, [{ venueId: "pacifica", symbol: "SOL", fundingRatePercent: 0.001 }]);
    await recordSnapshot(db, NOW, [{ venueId: "pacifica", symbol: "SOL", fundingRatePercent: 0.003 }]);
    const count = await db.execute("SELECT COUNT(*) AS n FROM funding_snapshots");
    expect(Number(count.rows[0].n)).toBe(1);
    expect((await snapshotNear(db, NOW, 0))?.rates[snapshotKey("pacifica", "SOL")]).toBe(0.003);
  });

  it("drops snapshots older than eight days", async () => {
    await recordSnapshot(db, NOW - 9 * DAY, [{ venueId: "phoenix", symbol: "SOL", fundingRatePercent: 0.001 }]);
    await recordSnapshot(db, NOW, [{ venueId: "phoenix", symbol: "SOL", fundingRatePercent: 0.001 }]);
    expect(await snapshotNear(db, NOW - 9 * DAY, HOUR)).toBeNull();
  });
});
