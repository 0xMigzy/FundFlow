import { describe, expect, it } from "vitest";

import earnNoneJson from "./__fixtures__/overview/earn-none.json";
import earnPayingJson from "./__fixtures__/overview/earn-paying.json";
import scanLowJson from "./__fixtures__/overview/scan-low.json";
import scanNoneJson from "./__fixtures__/overview/scan-none.json";
import scanRoutesJson from "./__fixtures__/overview/scan-routes.json";
import type { EarnData } from "./earn-view";
import { carryHistoryHours, featuredCarry, featuredRoute, payingCount, phoenixStale, pickFeatured, routeHref, type Featured } from "./featured";
import { decodeScanData, type ScanData, type ScanWire } from "./scan-routes";

// Test inputs only (src/lib/__fixtures__/overview, shaped like /api/earn and
// /api/scan): every fixture was fetched at the same instant.
const earnPaying = earnPayingJson as unknown as EarnData;
const earnNone = earnNoneJson as unknown as EarnData;
const scanRoutes = decodeScanData(scanRoutesJson as unknown as ScanWire);
const scanLow = decodeScanData(scanLowJson as unknown as ScanWire);
const scanNone = decodeScanData(scanNoneJson as unknown as ScanWire);
const NOW = earnPaying.fetchedAt + 10_000;
/** Past freshnessOf's stale window for market data (5 min). */
const STALE_NOW = earnPaying.fetchedAt + 5 * 60_000 + 1;

const without = (scan: ScanData, ...symbols: string[]): ScanData => ({ ...scan, markets: scan.markets.filter((m) => !symbols.includes(m.asset.symbol)) });
const symbolOf = (f: Featured | null) => (f?.kind === "carry" ? f.row.asset.symbol : f?.kind === "perp" ? f.route.asset.symbol : null);

describe("pickFeatured", () => {
  it("features the best paying Cash & carry market, lower risk first, without needing Scan's data", () => {
    // Scan's order: JUP (grade A, its warning shows in its risk line), then SOL (B), then WIF (C).
    const featured = pickFeatured(earnPaying, null, NOW);
    expect(featured?.kind).toBe("carry");
    expect(symbolOf(featured)).toBe("JUP");
    expect(featured?.fetchedAt).toBe(earnPaying.fetchedAt);
  });

  it("features Cash & carry on fresh Phoenix data with one positive market, whatever its warnings", () => {
    // Scan shows a closed stock market at +1.7% after fees with an Earn button: Overview features it too.
    const closed = { ...earnPaying.rows.find((r) => r.asset.symbol === "SOL")!, flags: ["marketClosed" as const, "thinBook" as const] };
    const fresh: EarnData = { ...earnNone, rows: [...earnNone.rows, closed] };
    const featured = pickFeatured(fresh, scanRoutes, NOW);
    expect(featured?.kind).toBe("carry");
    expect(symbolOf(featured)).toBe("SOL");
    expect(payingCount(fresh, NOW)).toBe(1);
  });

  it("judges staleness only once the browser has fetched the data", () => {
    // A server render can be handed an older cache entry: it features Cash & carry and lets the browser check.
    expect(pickFeatured(earnPaying, null, STALE_NOW, false)?.kind).toBe("carry");
    expect(payingCount(earnPaying, STALE_NOW, false)).toBe(3);
  });

  it("prefers a paying Cash & carry market over any perp-to-perp route", () => {
    expect(pickFeatured(earnPaying, scanRoutes, NOW)?.kind).toBe("carry");
  });

  it("falls back quietly to a route on stale Phoenix data", () => {
    const featured = pickFeatured(earnPaying, scanRoutes, STALE_NOW);
    expect(featured).toEqual({ kind: "perp", route: expect.anything(), fetchedAt: scanRoutes.fetchedAt });
    expect(symbolOf(featured)).toBe("ETH");
  });

  it("features a route when no Cash & carry market pays after fees", () => {
    const featured = pickFeatured(earnNone, scanRoutes, NOW);
    expect(featured?.kind).toBe("perp");
    expect(symbolOf(featured)).toBe("ETH");
  });

  it("waits for Scan's data before falling back from Cash & carry", () => {
    expect(pickFeatured(earnNone, null, NOW)).toBeNull();
    expect(pickFeatured(earnPaying, null, STALE_NOW)).toBeNull();
  });

  it("features a route without Earn's data, but never claims nothing pays without it", () => {
    expect(pickFeatured(null, scanRoutes, NOW)?.kind).toBe("perp");
    expect(pickFeatured(null, scanNone, NOW)).toBeNull();
  });

  it("shows neither when no Cash & carry market pays and no route qualifies", () => {
    expect(pickFeatured(earnNone, scanNone, NOW)).toEqual({ kind: "none", fetchedAt: scanNone.fetchedAt });
    expect(pickFeatured(earnPaying, scanNone, STALE_NOW)).toEqual({ kind: "none", fetchedAt: scanNone.fetchedAt });
  });
});

describe("featuredRoute", () => {
  it("takes the top of Scan's default ranking: hedgeable, no outlier, Gross APR at least 15%", () => {
    // WIF (245%, an outlier) and JUP (61%, thin book) rank out; ETH (30.66%, grade B) leads BTC (17.52%, building).
    const route = featuredRoute(scanRoutes)!;
    expect(route).toMatchObject({ marketKey: "coin:ethereum", longVenue: "BULK", shortVenue: "Binance", historyHours: 168 });
    expect(route.route.grossApr).toBeCloseTo(0.3066, 10);
  });

  it("keeps a 15%+ route ahead of a better-graded route under 15%", () => {
    // DOGE is graded A but pays 8.76%; BTC is still building history but pays 17.52%.
    const route = featuredRoute(without(scanRoutes, "ETH"))!;
    expect(route.asset.symbol).toBe("BTC");
    expect(route.route.grossApr).toBeCloseTo(0.1752, 10);
    expect(route.historyHours).toBe(40);
  });

  it("falls back to the best positive route under 15% when none reaches it", () => {
    // DOGE 8.76% leads SOL 4.38%; WIF, JUP and BONK (negative) stay out.
    const route = featuredRoute(scanLow)!;
    expect(route.asset.symbol).toBe("DOGE");
    expect(route.route.grossApr).toBeCloseTo(0.0876, 10);
  });

  it("never features an outlier, a route that isn't hedgeable or one that doesn't pay", () => {
    expect(featuredRoute(scanNone)).toBeNull();
  });
});

describe("featuredCarry and payingCount", () => {
  it("count the markets paying after fees on fresh Phoenix data only", () => {
    expect(payingCount(earnPaying, NOW)).toBe(3);
    expect(payingCount(earnNone, NOW)).toBe(0);
    expect(payingCount(earnPaying, STALE_NOW)).toBeNull();
    expect(featuredCarry(earnPaying, STALE_NOW)).toBeNull();
    expect(featuredCarry(earnNone, NOW)).toBeNull();
  });

  it("call Phoenix data stale after 5 minutes", () => {
    expect(phoenixStale(earnPaying, earnPaying.fetchedAt + 5 * 60_000)).toBe(false);
    expect(phoenixStale(earnPaying, STALE_NOW)).toBe(true);
  });
});

describe("carryHistoryHours", () => {
  it("turns the funding basis' days into hours, up to 168", () => {
    expect(carryHistoryHours({ avgDays: 1.5 })).toBe(36);
    expect(carryHistoryHours({ avgDays: 7 })).toBe(168);
    expect(carryHistoryHours({ avgDays: null })).toBe(0);
  });
});

describe("routeHref", () => {
  it("opens Scan's perp tab on the route's market", () => {
    expect(routeHref("coin:bitcoin")).toBe("/scan?tab=perp&route=coin%3Abitcoin");
  });
});
