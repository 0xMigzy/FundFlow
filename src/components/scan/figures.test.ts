import { describe, expect, it } from "vitest";

import {
  carrySources,
  DEFAULT_CARRY_SORT,
  flagLabels,
  fundingBasisText,
  intervalLabel,
  medianVerdict,
  nameList,
  nextCarrySort,
  parsePercentInput,
  parseScanTab,
  routeLinkAction,
  parseStored,
  parseStringList,
  parseStringRecord,
  percentInputText,
  sumKnown,
  venueFreshness,
} from "./figures";
import { DEFAULT_CARRY_FILTERS } from "@/lib/earn-view";
import { DEFAULT_SCAN_FILTERS } from "@/lib/scan-routes";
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

describe("parseScanTab", () => {
  it("accepts the two tabs only", () => {
    expect(parseScanTab("carry")).toBe("carry");
    expect(parseScanTab("perp")).toBe("perp");
    expect(parseScanTab("PERP")).toBeNull();
    expect(parseScanTab(["perp"])).toBeNull();
    expect(parseScanTab(undefined)).toBeNull();
  });
});

describe("minimum APR inputs", () => {
  it("reads percent text as a fraction", () => {
    expect(parsePercentInput("5")).toBe(0.05);
    expect(parsePercentInput(" 12.5 % ")).toBe(0.125);
    expect(parsePercentInput("0,5")).toBe(0.005);
    expect(parsePercentInput("-2")).toBe(-0.02);
    expect(parsePercentInput("−2")).toBe(-0.02);
    expect(parsePercentInput("0")).toBe(0);
    expect(parsePercentInput(".5")).toBe(0.005);
  });

  it("refuses text that isn't a number in range", () => {
    expect(parsePercentInput("")).toBeNull();
    expect(parsePercentInput("-")).toBeNull();
    expect(parsePercentInput("abc")).toBeNull();
    expect(parsePercentInput("1e3")).toBeNull();
    expect(parsePercentInput("20000")).toBeNull();
  });

  it("writes a fraction back as percent text, without float noise or negative zero", () => {
    expect(percentInputText(0.05)).toBe("5");
    expect(percentInputText(0.15)).toBe("15");
    expect(percentInputText(0.125)).toBe("12.5");
    expect(percentInputText(0.07)).toBe("7");
    expect(percentInputText(-0.02)).toBe("-2");
    expect(percentInputText(-0)).toBe("0");
    expect(parsePercentInput(percentInputText(0.333333))).toBe(0.3333);
  });
});

describe("Cash & carry labels", () => {
  it("names the funding basis", () => {
    expect(fundingBasisText({ avgDays: 7 })).toBe("7d avg");
    expect(fundingBasisText({ avgDays: 0.75 })).toBe("18h avg");
    expect(fundingBasisText({ avgDays: null })).toBe("now");
  });

  it("lists critical warnings in a fixed order", () => {
    expect(flagLabels({ flags: ["thinBook", "marketClosed", "fundingFlipped"], hourlyRate: -0.0001 })).toEqual(["Market closed", "Turned negative in the last day", "Thin book"]);
    expect(flagLabels({ flags: ["fundingFlipped"], hourlyRate: 0.0001 })).toEqual(["Turned positive in the last day"]);
    expect(flagLabels({ flags: [], hourlyRate: 0 })).toEqual([]);
  });

  it("flips a column's direction on a second click and starts another column in its natural direction", () => {
    expect(nextCarrySort(DEFAULT_CARRY_SORT, "apr")).toEqual({ key: "apr", dir: "desc" });
    expect(nextCarrySort({ key: "apr", dir: "desc" }, "apr")).toEqual({ key: "apr", dir: "asc" });
    expect(nextCarrySort({ key: "apr", dir: "desc" }, "breakEven")).toEqual({ key: "breakEven", dir: "asc" });
  });

  it("reports each source with data and its freshness", () => {
    const sources = carrySources({ market: NOW - 10_000, quotes: NOW - 3 * 3_600_000, history: null }, NOW);
    expect(sources.map((s) => [s.source, s.state])).toEqual([
      ["market", "live"],
      ["quotes", "delayed"],
    ]);
    expect(carrySources({ market: NOW - 10 * 60_000, quotes: null, history: null }, NOW)[0]).toMatchObject({ state: "stale", updatedAt: NOW - 10 * 60_000 });
  });
});

describe("stored page state", () => {
  it("keeps stored fields of the right type and choice, and defaults the rest", () => {
    const stored = { query: "sol", category: "stocks", minApr: 0.1, watchOnly: "yes", extra: 1 };
    expect(parseStored(stored, DEFAULT_CARRY_FILTERS, { category: ["all", "crypto", "tradfi"] })).toEqual({
      ...DEFAULT_CARRY_FILTERS,
      query: "sol",
      minApr: 0.1,
    });
  });

  it("drops a field an older version stored and fills one it didn't", () => {
    // Perp to perp once kept a watchlist filter and had no minimum.
    const older = { query: "", category: "all", routeType: "all", hedgeableOnly: false, watchOnly: true };
    expect(parseStored(older, DEFAULT_SCAN_FILTERS)).toEqual({ ...DEFAULT_SCAN_FILTERS, hedgeableOnly: false });
  });

  it("keeps a stored Show outliers choice and defaults a malformed one", () => {
    expect(parseStored({ showOutliers: true }, DEFAULT_SCAN_FILTERS)).toEqual({ ...DEFAULT_SCAN_FILTERS, showOutliers: true });
    expect(parseStored({ showOutliers: "yes" }, DEFAULT_SCAN_FILTERS)?.showOutliers).toBe(false);
  });

  it("refuses values that aren't objects, and non-finite numbers", () => {
    expect(parseStored(null, DEFAULT_SCAN_FILTERS)).toBeNull();
    expect(parseStored([1], DEFAULT_SCAN_FILTERS)).toBeNull();
    expect(parseStored({ minApr: Number.NaN }, DEFAULT_SCAN_FILTERS)?.minApr).toBe(0.15);
  });

  it("reads string lists and records", () => {
    expect(parseStringList(["a", "b"])).toEqual(["a", "b"]);
    expect(parseStringList(["a", 1])).toBeNull();
    expect(parseStringRecord({ a: "x" })).toEqual({ a: "x" });
    expect(parseStringRecord({ a: 1 })).toBeNull();
    expect(parseStringRecord(["x"])).toBeNull();
  });
});

describe("route deep links", () => {
  it("expands a market the current filters list", () => {
    expect(routeLinkAction("coin:bitcoin", ["coin:bitcoin"], [])).toBe("expand");
  });

  it("resets the filters first when only the defaults list the market", () => {
    expect(routeLinkAction("coin:solana", ["coin:bitcoin"], ["coin:bitcoin", "coin:solana"])).toBe("resetAndExpand");
  });

  it("ignores an unknown market, or one even the defaults hide", () => {
    expect(routeLinkAction("coin:nope", ["coin:bitcoin"], ["coin:bitcoin"])).toBe("ignore");
  });
});
