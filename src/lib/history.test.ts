import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import bulkJson from "./__fixtures__/bulk-funding-sol.json";
import pacificaJson from "./__fixtures__/pacifica-funding-jup.json";
import phoenixJson from "./__fixtures__/phoenix-funding-jup.json";
import {
  HISTORY_MIN_HOURS,
  latestHours,
  loadWeeks,
  migrateHistory,
  parseBulkRates,
  parsePacificaRates,
  parsePhoenixRates,
  saveHistory,
  weekFrom,
} from "./history";

const HOUR = 3600;

// Recorded real responses (8 Dec 2026), trimmed.
describe("venue history parsers", () => {
  it("reads Phoenix's percent-per-hour rates and unix-second timestamps", () => {
    const points = parsePhoenixRates(phoenixJson, 1);
    expect(points[0].hour).toBe(1796162400);
    expect(points[0].ratePerHour).toBeCloseTo(-0.00002888, 15);
    // 1796166001 is one second past the hour.
    expect(points[1].hour).toBe(1796166000);
    expect(points.at(-1)!.hour).toBe(1796763600);
    expect(points.at(-1)!.ratePerHour).toBeCloseTo(-0.00010028, 15);
  });

  it("spreads a Phoenix settlement over the market's funding interval", () => {
    const hourly = parsePhoenixRates(phoenixJson, 1);
    const eightHourly = parsePhoenixRates(phoenixJson, 8);
    expect(eightHourly[0].hour).toBe(hourly[0].hour);
    expect(eightHourly[0].ratePerHour).toBeCloseTo(-0.00002888 / 8, 15);
  });

  it("reads Pacifica's settled hourly rate and millisecond timestamps", () => {
    const points = parsePacificaRates(pacificaJson);
    expect(points[0]).toEqual({ hour: 1796763600, ratePerHour: -0.00004261 });
    expect(points).toHaveLength(3);
  });

  it("reads BULK's hourly rates and RFC 3339 timestamps", () => {
    const points = parseBulkRates(bulkJson);
    expect(points.at(-1)).toEqual({ hour: 1796763600, ratePerHour: 0.00001027 });
    expect(points[0].hour).toBe(1796756400);
  });

  it("rejects responses that don't have the expected shape", () => {
    expect(() => parsePhoenixRates({ rates: "nope" }, 1)).toThrow();
    expect(() => parsePacificaRates({ success: false, data: null })).toThrow();
  });
});

describe("weekFrom", () => {
  const now = 1796763600; // start of the current hour
  const fullWeek = Array.from({ length: 168 }, (_, i) => ({ hour: now - i * HOUR, ratePerHour: 0.00001 }));

  it("returns the last 168 hours, oldest first", () => {
    const week = weekFrom(fullWeek, now)!;
    expect(week).toHaveLength(168);
  });

  it("ignores points older than 7 days or in the future", () => {
    const extra = [...fullWeek, { hour: now - 168 * HOUR, ratePerHour: 9 }, { hour: now + HOUR, ratePerHour: 9 }];
    expect(weekFrom(extra, now)).not.toContain(9);
  });

  it("is null until history reaches back the full 7 days", () => {
    const sixDays = fullWeek.filter((p) => p.hour > now - 144 * HOUR);
    expect(weekFrom(sixDays, now)).toBeNull();
  });

  it("tolerates a few missing hours but never fills them in", () => {
    const gappy = fullWeek.filter((_, i) => i % 40 !== 5); // 5 hours missing
    expect(weekFrom(gappy, now)).toHaveLength(163);
    const tooGappy = fullWeek.filter((_, i) => i < 2 || i % 10 !== 5); // 17 hours missing
    expect(168 - 17).toBeLessThan(HISTORY_MIN_HOURS);
    expect(weekFrom(tooGappy, now)).toBeNull();
  });

  it("is null with no history at all", () => {
    expect(weekFrom([], now)).toBeNull();
  });
});

describe("history store", () => {
  let db: Client;
  const now = 1796763600;

  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await migrateHistory(db);
  });
  afterEach(() => db.close());

  it("loads a full week per market and nothing for markets still building", async () => {
    const week = Array.from({ length: 168 }, (_, i) => ({ hour: now - i * HOUR, ratePerHour: i % 2 ? 0.00001 : 0.00002 }));
    await saveHistory(db, "phoenix", "SOL", week);
    await saveHistory(db, "pacifica", "SOL-PERP_USDC", week.slice(0, 3));

    const weeks = await loadWeeks(db, now);
    expect(weeks["phoenix|SOL"]).toHaveLength(168);
    expect(weeks["phoenix|SOL"]![167]).toBe(0.00002); // newest last
    expect(weeks["pacifica|SOL-PERP_USDC"]).toBeNull();
  });

  it("replaces a stored hour instead of duplicating it", async () => {
    await saveHistory(db, "bulk", "SOL-USD", [{ hour: now, ratePerHour: 0.00001 }]);
    await saveHistory(db, "bulk", "SOL-USD", [{ hour: now, ratePerHour: 0.00003 }]);
    const rows = await db.execute("SELECT rate_per_hour FROM funding_history");
    expect(rows.rows.map((r) => Number(r.rate_per_hour))).toEqual([0.00003]);
  });

  it("reports the newest stored hour per market, to fetch only what's missing", async () => {
    await saveHistory(db, "pacifica", "SOL-PERP_USDC", [
      { hour: now - 2 * HOUR, ratePerHour: 0.00001 },
      { hour: now - HOUR, ratePerHour: 0.00001 },
    ]);
    expect(await latestHours(db)).toEqual({ "pacifica|SOL-PERP_USDC": now - HOUR });
  });

  it("drops history older than 8 days", async () => {
    await saveHistory(db, "phoenix", "JUP", [{ hour: now - 9 * 24 * HOUR, ratePerHour: 0.00001 }]);
    await saveHistory(db, "phoenix", "JUP", [{ hour: now, ratePerHour: 0.00001 }]);
    const rows = await db.execute("SELECT COUNT(*) AS n FROM funding_history");
    expect(Number(rows.rows[0].n)).toBe(1);
  });
});
