import { describe, expect, it } from "vitest";

import { intervalLabel, medianVerdict, nameList, sumKnown, venueFreshness } from "./figures";
import type { ScanVenue } from "@/lib/scan-routes";

const NOW = 1_800_000_000_000;

function venue(id: string, over: Partial<ScanVenue> = {}): ScanVenue {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    kind: "dex",
    supported: false,
    logo: null,
    source: "coingecko",
    fetchedAt: NOW,
    expectedMs: 30_000,
    markets: 10,
    unavailable: null,
    ...over,
  };
}

describe("venueFreshness", () => {
  it("counts live venues and explains the rest, worst first", () => {
    const f = venueFreshness(
      [
        venue("phoenix"),
        venue("bulk", { fetchedAt: NOW - 2 * 60_000 }),
        venue("pacifica", { fetchedAt: NOW - 10 * 60_000 }),
        venue("binance", { fetchedAt: null, unavailable: "CoinGecko didn't answer." }),
        venue("okx", { fetchedAt: NOW - 8 * 60_000, expectedMs: 10 * 60_000 }),
      ],
      NOW
    );
    expect(f).toMatchObject({ live: 2, total: 5, overall: "stale" });
    expect(f.issues.map((i) => [i.venue.id, i.state])).toEqual([
      ["binance", "noData"],
      ["pacifica", "stale"],
      ["bulk", "delayed"],
    ]);
    expect(f.issues[0].reason).toBe("CoinGecko didn't answer.");
    expect(f.issues[2].reason).toBe("Last updated 2m ago (expected every 30s).");
  });

  it("treats a venue with a reason it can't be used as no data, even with a timestamp", () => {
    const f = venueFreshness([venue("bulk", { unavailable: "Funding intervals unverified." })], NOW);
    expect(f.issues[0]).toMatchObject({ state: "noData", reason: "Funding intervals unverified." });
  });

  it("is live overall only when every venue is", () => {
    expect(venueFreshness([venue("a"), venue("b")], NOW)).toMatchObject({ live: 2, overall: "live", issues: [] });
    expect(venueFreshness([venue("a"), venue("b", { fetchedAt: NOW - 2 * 60_000 })], NOW).overall).toBe("delayed");
  });
});

describe("medianVerdict", () => {
  // Hourly rates for a given APR: apr ÷ 8,760.
  const hourly = (apr: number) => apr / 8760;
  const median = (medianApr: number) => ({ medianApr, venues: 5 });

  it("uses Earn's bands around a positive median", () => {
    expect(medianVerdict(hourly(0.12), median(0.1))).toBe("marketWide");
    expect(medianVerdict(hourly(0.18), median(0.1))).toBe("aboveMarket");
    expect(medianVerdict(hourly(0.25), median(0.1))).toBe("venueSpecific");
    expect(medianVerdict(hourly(0.02), median(0.1))).toBe("belowMarket");
    expect(medianVerdict(hourly(-0.1), median(0.1))).toBe("belowMarket");
  });

  it("handles a negative median symmetrically", () => {
    expect(medianVerdict(hourly(-0.08), median(-0.1))).toBe("marketWide");
    expect(medianVerdict(hourly(-0.3), median(-0.1))).toBe("venueSpecific");
    expect(medianVerdict(hourly(0.05), median(-0.1))).toBe("aboveMarket");
    expect(medianVerdict(hourly(-0.17), median(-0.1))).toBe("belowMarket");
  });

  it("calls only a zero rate market-wide against a zero median", () => {
    expect(medianVerdict(0, median(0))).toBe("marketWide");
    expect(medianVerdict(hourly(0.05), median(0))).toBe("venueSpecific");
  });
});

describe("intervalLabel", () => {
  it("reads settlement intervals in words", () => {
    expect(intervalLabel(1)).toBe("1 hour");
    expect(intervalLabel(8)).toBe("8 hours");
    expect(intervalLabel(0.5)).toBe("30 minutes");
  });
});

describe("sumKnown", () => {
  it("adds the known values and counts them", () => {
    expect(sumKnown([1_000, null, 2_500])).toEqual({ total: 3_500, count: 2 });
    expect(sumKnown([null, null])).toBeNull();
  });
});

describe("nameList", () => {
  it("joins venue names in plain English", () => {
    expect(nameList([])).toBe("");
    expect(nameList(["Phoenix"])).toBe("Phoenix");
    expect(nameList(["Phoenix", "BULK"])).toBe("Phoenix and BULK");
    expect(nameList(["Phoenix", "BULK", "Backpack", "Pacifica"])).toBe("Phoenix, BULK, Backpack and Pacifica");
  });
});
