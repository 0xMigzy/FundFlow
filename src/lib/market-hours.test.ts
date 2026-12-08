import { describe, expect, it } from "vitest";
import { isUsStockMarketOpen } from "./market-hours";

describe("isUsStockMarketOpen", () => {
  it("is open during the core session on a trading day (EST, UTC−5)", () => {
    expect(isUsStockMarketOpen(new Date("2026-12-08T14:30:00Z"))).toBe(true); // 9:30 ET
    expect(isUsStockMarketOpen(new Date("2026-12-08T20:59:00Z"))).toBe(true); // 15:59 ET
  });

  it("is closed before the open and from the close", () => {
    expect(isUsStockMarketOpen(new Date("2026-12-08T14:29:00Z"))).toBe(false); // 9:29 ET
    expect(isUsStockMarketOpen(new Date("2026-12-08T21:00:00Z"))).toBe(false); // 16:00 ET
  });

  it("follows daylight saving time (EDT, UTC−4)", () => {
    expect(isUsStockMarketOpen(new Date("2026-07-08T13:30:00Z"))).toBe(true); // 9:30 EDT
    expect(isUsStockMarketOpen(new Date("2026-07-08T13:29:00Z"))).toBe(false);
  });

  it("is closed at weekends", () => {
    expect(isUsStockMarketOpen(new Date("2026-12-12T16:00:00Z"))).toBe(false); // Saturday
    expect(isUsStockMarketOpen(new Date("2026-12-13T16:00:00Z"))).toBe(false); // Sunday
  });

  it("is closed on NYSE holidays, including observed ones", () => {
    expect(isUsStockMarketOpen(new Date("2026-11-26T16:00:00Z"))).toBe(false); // Thanksgiving
    expect(isUsStockMarketOpen(new Date("2027-12-24T16:00:00Z"))).toBe(false); // Christmas observed
  });

  it("closes at 1:00 p.m. ET on early-close days", () => {
    expect(isUsStockMarketOpen(new Date("2026-11-27T17:59:00Z"))).toBe(true); // 12:59 ET
    expect(isUsStockMarketOpen(new Date("2026-11-27T18:00:00Z"))).toBe(false); // 13:00 ET
  });
});
