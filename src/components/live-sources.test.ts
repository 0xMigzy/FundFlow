import { describe, expect, it } from "vitest";

import { carryLiveSources, pendingSources, portfolioLiveSources, venueLiveSources } from "./live-sources";
import type { ScanVenue } from "@/lib/scan-routes";

const NOW = 1_800_000_000_000;

function venue(id: string, over: Partial<ScanVenue> = {}): ScanVenue {
  return { id, name: id.toUpperCase(), kind: "dex", supported: true, logo: null, source: "venue", fetchedAt: NOW - 10_000, expectedMs: 30_000, markets: 12, unavailable: null, ...over };
}

describe("venueLiveSources", () => {
  it("lists the venues that aren't live first, each with why", () => {
    const sources = venueLiveSources([venue("a"), venue("b", { fetchedAt: null, unavailable: "Not responding." }), venue("c", { fetchedAt: NOW - 20 * 60_000 })], NOW);
    expect(sources.map((s) => [s.name, s.state])).toEqual([
      ["B", "noData"],
      ["C", "stale"],
      ["A", "live"],
    ]);
    expect(sources[0].detail).toBe("Not responding.");
    expect(sources[2].detail).toBe("Updated 10s ago · 12 markets");
  });

  it("is all live when every venue reported within its window", () => {
    expect(venueLiveSources([venue("a"), venue("b", { markets: 1 })], NOW).every((s) => s.state === "live")).toBe(true);
  });
});

describe("carryLiveSources", () => {
  it("skips a source with nothing behind the rows and ages the others", () => {
    const sources = carryLiveSources({ market: NOW - 5_000, quotes: NOW - 3 * 60 * 60_000, history: null }, NOW);
    expect(sources).toEqual([
      { name: "Phoenix funding and prices", state: "live", detail: "Updated 5s ago" },
      { name: "Jupiter round-trip quotes", state: "delayed", detail: "Updated 3h ago" },
    ]);
  });
});

describe("portfolioLiveSources", () => {
  it("waits for the first answer", () => {
    expect(portfolioLiveSources(null, false, NOW, 60_000).every((s) => s.state === null)).toBe(true);
  });

  it("says no data when the first answer failed", () => {
    expect(portfolioLiveSources(null, true, NOW, 60_000).map((s) => s.state)).toEqual(["noData", "noData"]);
  });

  it("goes from live to delayed to stale as refreshes are missed", () => {
    expect(portfolioLiveSources(NOW - 30_000, false, NOW, 60_000)[0].state).toBe("live");
    expect(portfolioLiveSources(NOW - 3 * 60_000, false, NOW, 60_000)[0].state).toBe("delayed");
    expect(portfolioLiveSources(NOW - 6 * 60_000, false, NOW, 60_000)[1].state).toBe("stale");
  });
});

describe("pendingSources", () => {
  it("keeps the names and clears every state, so the status says Loading", () => {
    expect(pendingSources([{ name: "A", state: "stale", detail: "old" }])).toEqual([{ name: "A", state: null }]);
  });
});
