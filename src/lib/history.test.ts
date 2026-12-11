import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import bulkJson from "./__fixtures__/bulk-funding-sol.json";
import backpackHistory from "./__fixtures__/venues/backpack-funding-history.json";
import pacificaJson from "./__fixtures__/pacifica-funding-btc.json";
import phoenixJson from "./__fixtures__/phoenix-funding-jup.json";
import {
  CHART_DAYS,
  dailyFunding,
  fundingAverage,
  HISTORY_HOURS,
  HISTORY_MIN_HOURS,
  hourlySlots,
  latestHours,
  loadWeekStats,
  migrateHistory,
  parseBackpackRates,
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

  // Recorded 11 Dec 2026 (BTC, newest first).
  it("reads Pacifica's settled hourly rate, its sign and millisecond timestamps", () => {
    const points = parsePacificaRates(pacificaJson);
    expect(points[0]).toEqual({ hour: 1796950800, ratePerHour: 0.00000117 });
    expect(points[1]).toEqual({ hour: 1796947200, ratePerHour: -0.00000015 });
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

describe("hourlySlots", () => {
  it("keeps each stored hour in its slot, oldest first, and null for missing hours", () => {
    const now = 1796950800;
    const slots = hourlySlots(
      [
        { hour: now, ratePerHour: 0.3 },
        { hour: now - 2 * HOUR, ratePerHour: 0.1 },
        { hour: now - HISTORY_HOURS * HOUR, ratePerHour: 9 },
        { hour: now + HOUR, ratePerHour: 9 },
      ],
      now
    );
    expect(slots).toHaveLength(HISTORY_HOURS);
    expect(slots.slice(-3)).toEqual([0.1, null, 0.3]);
    expect(slots.filter((s) => s !== null)).toHaveLength(2);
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
    await saveHistory(db, "bulk", "SOL-USD", week.slice(0, 3));

    const { weeks, averages } = await loadWeekStats(db, now);
    expect(weeks["phoenix|SOL"]).toHaveLength(168);
    expect(weeks["phoenix|SOL"]![167]).toBe(0.00002); // newest last
    expect(weeks["bulk|SOL-USD"]).toBeNull();
    expect(averages["phoenix|SOL"].hourlyRate).toBeCloseTo(0.000015, 15);
    expect(averages["phoenix|SOL"].days).toBe(7);
    // Still building, but its 3 hours are averaged.
    expect(averages["bulk|SOL-USD"].hourlyRate).toBeCloseTo(0.00002 * (2 / 3) + 0.00001 / 3, 15);
    expect(averages["bulk|SOL-USD"].days).toBe(3 / 24);
  });

  it("replaces a stored hour instead of duplicating it", async () => {
    await saveHistory(db, "bulk", "SOL-USD", [{ hour: now, ratePerHour: 0.00001 }]);
    await saveHistory(db, "bulk", "SOL-USD", [{ hour: now, ratePerHour: 0.00003 }]);
    const rows = await db.execute("SELECT rate_per_hour FROM funding_history");
    expect(rows.rows.map((r) => Number(r.rate_per_hour))).toEqual([0.00003]);
  });

  it("reports the newest stored hour per market, to fetch only what's missing", async () => {
    await saveHistory(db, "bulk", "SOL-USD", [
      { hour: now - 2 * HOUR, ratePerHour: 0.00001 },
      { hour: now - HOUR, ratePerHour: 0.00001 },
    ]);
    expect(await latestHours(db)).toEqual({ "bulk|SOL-USD": now - HOUR });
  });

  it("drops history older than 8 days", async () => {
    await saveHistory(db, "phoenix", "JUP", [{ hour: now - 9 * 24 * HOUR, ratePerHour: 0.00001 }]);
    await saveHistory(db, "phoenix", "JUP", [{ hour: now, ratePerHour: 0.00001 }]);
    const rows = await db.execute("SELECT COUNT(*) AS n FROM funding_history");
    expect(Number(rows.rows[0].n)).toBe(1);
  });
});

describe("Backpack funding history", () => {
  // GET https://api.backpack.exchange/api/v1/fundingRates?symbol=SOL_USDC_PERP&limit=4, at 16:53:58 UTC.
  const now = Date.parse("2026-12-09T16:53:58Z") / 1000;

  it("reads a fraction per hour under each settlement hour and drops the hour still in progress", () => {
    expect(parseBackpackRates(backpackHistory, now)).toEqual([
      { hour: Date.parse("2026-12-09T16:00:00Z") / 1000, ratePerHour: -0.000011232 },
      { hour: Date.parse("2026-12-09T15:00:00Z") / 1000, ratePerHour: -0.000009833 },
      { hour: Date.parse("2026-12-09T14:00:00Z") / 1000, ratePerHour: -0.000019524 },
    ]);
  });
});

describe("fundingAverage", () => {
  const now = 1796763600;

  it("averages the hours stored in the last 7 days, over 7 days at most", () => {
    const points = Array.from({ length: 200 }, (_, i) => ({ hour: now - i * HOUR, ratePerHour: i < HISTORY_HOURS ? 0.00001 : 1 }));
    expect(fundingAverage(points, now)).toEqual({ hourlyRate: expect.closeTo(0.00001, 15), days: 7 });
  });

  it("averages what exists under 7 days and leaves gaps out", () => {
    const fourDays = Array.from({ length: 96 }, (_, i) => ({ hour: now - i * HOUR, ratePerHour: i % 2 ? -0.00001 : 0.00003 }));
    expect(fundingAverage(fourDays, now)).toEqual({ hourlyRate: expect.closeTo(0.00001, 15), days: 4 });
    // Hours after the current one don't count.
    expect(fundingAverage([{ hour: now + HOUR, ratePerHour: 0.00001 }], now)).toBeNull();
  });

  it("is null without history, so the row falls back to the current rate", () => {
    expect(fundingAverage([], now)).toBeNull();
  });
});

describe("dailyFunding", () => {
  // 11 Dec 2026, 06:30 UTC.
  const day = 24 * HOUR;
  const midnight = Math.floor(Date.UTC(2026, 11, 11) / 1000);
  const nowSeconds = midnight + 6.5 * HOUR;

  it("buckets 30 UTC days ending today, each the yearly rate of that day's mean hourly rate", () => {
    const points = [
      // Today so far: two hours.
      { hour: midnight, ratePerHour: 0.00002 },
      { hour: midnight + 5 * HOUR, ratePerHour: 0.00004 },
      // Yesterday's last hour.
      { hour: midnight - HOUR, ratePerHour: -0.00001 },
      // The first day of the window.
      { hour: midnight - 29 * day, ratePerHour: 0.00001 },
      // Before the window: ignored.
      { hour: midnight - 29 * day - HOUR, ratePerHour: 1 },
    ];
    const h = dailyFunding("SOL", points, nowSeconds);
    expect(h.days).toHaveLength(CHART_DAYS);
    expect(h.from).toBe("2026-11-12");
    expect(h.to).toBe("2026-12-11");
    expect(h.days[0]).toEqual({ date: "2026-11-12", apr: expect.closeTo(0.00001 * 8760, 9) });
    expect(h.days[28]).toEqual({ date: "2026-12-10", apr: expect.closeTo(-0.00001 * 8760, 9) });
    expect(h.days[29]).toEqual({ date: "2026-12-11", apr: expect.closeTo(0.00003 * 8760, 9) });
    // Days without data stay null, never filled in.
    expect(h.days.slice(1, 28).every((d) => d.apr === null)).toBe(true);
    expect(h.daysWithData).toBe(3);
    expect(h.positiveShare).toBeCloseTo(2 / 3, 12);
    expect(h.averageApr).toBeCloseTo(((0.00001 - 0.00001 + 0.00003) * 8760) / 3, 9);
  });

  it("reports no average or positive share without data", () => {
    const h = dailyFunding("SOL", [], nowSeconds);
    expect(h).toMatchObject({ symbol: "SOL", averageApr: null, positiveShare: null, daysWithData: 0 });
    expect(h.days.every((d) => d.apr === null)).toBe(true);
  });
});
