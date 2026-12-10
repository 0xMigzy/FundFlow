import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { alignWeek, loadFundingWeeks, mergeHour, saveFundingHour, WEEK_HOURS } from "./funding-weeks";

const H = 3600;
const NOW = 1_796_828_400; // 9 Dec 2026 15:00 UTC, on the hour

describe("mergeHour", () => {
  it("starts a market's week at its first recorded hour", () => {
    expect(mergeHour(null, NOW, 0.00001)).toEqual({ startHour: NOW, rates: [0.00001] });
  });

  it("appends each hour and leaves skipped hours empty", () => {
    let row = mergeHour(null, NOW, 0.00001);
    row = mergeHour(row, NOW + H, 0.00002);
    row = mergeHour(row, NOW + 3 * H, 0.00004);
    expect(row).toEqual({ startHour: NOW, rates: [0.00001, 0.00002, null, 0.00004] });
  });

  it("replaces the hour when the cron runs twice in it", () => {
    const row = mergeHour(mergeHour(null, NOW, 0.00001), NOW, 0.00003);
    expect(row).toEqual({ startHour: NOW, rates: [0.00003] });
  });

  it("keeps only the last 168 hours", () => {
    let row = mergeHour(null, NOW, 0.1);
    for (let h = 1; h < 200; h++) row = mergeHour(row, NOW + h * H, h);
    expect(row.rates).toHaveLength(WEEK_HOURS);
    expect(row.startHour).toBe(NOW + 32 * H);
    expect(row.rates[0]).toBe(32);
  });
});

describe("alignWeek", () => {
  it("lines a row up with the 168 hours ending now, oldest first", () => {
    const week = alignWeek({ startHour: NOW - 2 * H, rates: [1, null, 3] }, NOW);
    expect(week).toHaveLength(WEEK_HOURS);
    expect(week.slice(-3)).toEqual([1, null, 3]);
    expect(week.slice(0, -3).every((r) => r === null)).toBe(true);
    // An hour later the same row has moved one slot back.
    expect(alignWeek({ startHour: NOW - 2 * H, rates: [1, null, 3] }, NOW + H).slice(-4)).toEqual([1, null, 3, null]);
  });
});

describe("funding_weeks table", () => {
  let db: Client;
  beforeEach(() => {
    db = createClient({ url: ":memory:" });
  });
  afterEach(() => db.close());

  it("records an hour per market in batches and reads the weeks back", async () => {
    const entries = Array.from({ length: 900 }, (_, i) => ({ venueId: "binance_futures", symbol: `C${i}USDT`, ratePerHour: i / 1e6 }));
    expect(await saveFundingHour(db, NOW, entries)).toBe(900);
    expect(await saveFundingHour(db, NOW + H, entries.slice(0, 1))).toBe(1);
    const weeks = await loadFundingWeeks(db, NOW + H);
    expect(Object.keys(weeks)).toHaveLength(900);
    expect(weeks["binance_futures|C0USDT"].slice(-2)).toEqual([0, 0]);
    expect(weeks["binance_futures|C5USDT"].slice(-2)).toEqual([0.000005, null]);
  });

  it("drops markets not seen for 8 days", async () => {
    await saveFundingHour(db, NOW, [{ venueId: "okex_swap", symbol: "OLD-USDT-SWAP", ratePerHour: 0.00001 }]);
    await saveFundingHour(db, NOW + 9 * 24 * H, [{ venueId: "okex_swap", symbol: "BTC-USDT-SWAP", ratePerHour: 0.00001 }]);
    expect(Object.keys(await loadFundingWeeks(db, NOW + 9 * 24 * H))).toEqual(["okex_swap|BTC-USDT-SWAP"]);
  });
});
