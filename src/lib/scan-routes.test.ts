import { describe, expect, it } from "vitest";

import type { PerpTicker } from "./coingecko";
import { intervalKey, type StoredIntervals } from "./funding-intervals";
import { otherVenueMarkets, type VenueStatus } from "./other-venues";
import type { Asset, Market } from "./overview-model";
import {
  buildScanData,
  contractMultiplier,
  decodeScanData,
  DEFAULT_SCAN_FILTERS,
  isOutlierRoute,
  encodeScanData,
  defaultSelection,
  exchangeKindOf,
  per8hRate,
  quoteCurrency,
  routeAssetKey,
  routeTypeOf,
  scanRows,
  selectRoutes,
  stableScanOrder,
  type Route,
  type RouteWarning,
  type ScanFilters,
  type ScanMarket,
  type ScanSortKey,
  type VenueSelection,
} from "./scan-routes";
import { historyKey, venueById } from "./venues";

// Friday 11 Dec 2026, 10:00 in New York: the US market is open.
const NOW = new Date("2026-12-11T15:00:00Z");
const NOW_MS = NOW.getTime();
const HOUR_MS = 3_600_000;

const asset = (key: string, symbol: string, name: string, assetType: string | null = null): Asset => {
  const [kind, id] = key.split(":") as ["coin" | "rwa", string];
  return { key, kind, id, symbol, name, image: `https://img/${id}.png`, assetType };
};
const BTC = asset("coin:bitcoin", "BTC", "Bitcoin");
const WIF = asset("coin:dogwifcoin", "WIF", "dogwifhat");
const AAPL = asset("rwa:apple", "AAPL", "Apple", "stock");

/** A Solana venue's market; rates are fractions per hour, chosen for easy sums. */
function solana(venueId: string, symbol: string, a: Asset, hourlyRate: number, o: Partial<Market> = {}): Market {
  const v = venueById(venueId)!;
  return {
    venue: { id: v.id, name: v.name, type: v.type, takerFeeBps: v.takerFeeBps },
    symbol,
    asset: a,
    hourlyRate,
    intervalHours: 1,
    apr: hourlyRate * 8760,
    spreadPercent: null,
    openInterestUsd: 5_000_000,
    volume24hUsd: 5_000_000,
    priceUsd: 100_000,
    eligible: true,
    ...o,
  };
}

/** Shaped like CoinGecko /derivatives: funding_rate in percent per the market's own interval. */
function ticker(venueId: string, symbol: string, coinId: string, fundingRatePercent: number, o: Partial<PerpTicker> = {}): PerpTicker {
  return {
    venueId,
    symbol,
    indexId: symbol,
    coinId,
    rwaId: null,
    fundingRatePercent,
    spreadPercent: null,
    openInterestUsd: 5_000_000,
    volume24hUsd: 5_000_000,
    priceUsd: 100_000,
    ...o,
  };
}

// Binance and Bybit set intervals per market (8 hours here); edgeX settles every 4 hours, Hyperliquid and Lighter every hour.
const INTERVALS: StoredIntervals = {
  markets: {
    [intervalKey("binance_futures", "BTCUSDT")]: { hours: 8 },
    [intervalKey("bybit", "BTCUSDT")]: { hours: 8 },
    [intervalKey("binance_futures", "1000BONKUSDT")]: { hours: 8 },
    [intervalKey("okex_swap", "BONK-USDT-SWAP")]: { hours: 8 },
  },
  venues: new Set(["binance_futures", "bybit", "okex_swap"]),
};

const BTC_SOLANA = [
  solana("phoenix", "BTC", BTC, 0.00001),
  solana("bulk", "BTC-USD", BTC, 0.00002),
  solana("backpack-futures", "BTC_USDC_PERP", BTC, -0.00001),
  solana("pacifica", "BTC-PERP_USDC", BTC, 0.00001),
];
const BTC_OTHER = [
  ticker("binance_futures", "BTCUSDT", "bitcoin", 0.08), // 0.08% per 8h = 0.01% an hour
  ticker("bybit", "BTCUSDT", "bitcoin", 0.01), // 0.01% per 8h = 0.00125% an hour
  ticker("hyperliquid", "BTC-USD", "bitcoin", 0.003), // 0.003% an hour
  ticker("lighter", "BTC_USDC", "bitcoin", 0.001), // 0.001% an hour
  ticker("edgex", "BTCUSDT", "bitcoin", 0.02), // 0.02% per 4h = 0.005% an hour
];

function scan(
  solanaMarkets: Market[],
  tickers: PerpTicker[],
  o: { weeks?: Record<string, (number | null)[]>; otherFetchedAt?: number; statuses?: Record<string, VenueStatus>; venueRated?: string[]; now?: Date } = {}
) {
  const other = otherVenueMarkets({ solanaMarkets, tickers, intervals: INTERVALS });
  const venues = other.venues.map((v) => ({ ...v, status: o.statuses?.[v.id] ?? v.status }));
  const now = o.now ?? NOW;
  return buildScanData({
    solana: {
      markets: solanaMarkets,
      fetchedAt: now.getTime(),
      venueFetchedAt: { phoenix: now.getTime(), bulk: now.getTime(), "backpack-futures": now.getTime(), pacifica: now.getTime() },
      venueRated: o.venueRated ?? solanaMarkets.map((m) => historyKey(m.venue.id, m.symbol)),
    },
    other: { markets: other.markets, venues, fetchedAt: o.otherFetchedAt ?? now.getTime() },
    logos: {},
    medians: {},
    weeks: o.weeks ?? {},
    now,
  });
}

const btc = (o?: Parameters<typeof scan>[2]) => scan(BTC_SOLANA, BTC_OTHER, o).markets.find((m) => m.key === "coin:bitcoin")!;
const venuesOf = (m: ScanMarket, r: Route) => [m.legs[r.long].venueId, m.legs[r.short].venueId];
const pair = (m: ScanMarket, a: string, b: string) => m.routes.find((r) => [a, b].every((v) => venuesOf(m, r).includes(v)));
const flat = (n: number) => Array<number>(168).fill(n);

describe("venues and route types", () => {
  it("labels Phoenix, BULK and Pacifica DEXs, Backpack a CEX and the rest by their type", () => {
    expect(["phoenix", "bulk", "pacifica", "backpack-futures", "binance_futures", "hyperliquid"].map(exchangeKindOf)).toEqual([
      "dex",
      "dex",
      "dex",
      "cex",
      "cex",
      "dex",
    ]);
    expect(routeTypeOf("cex", "dex")).toBe("dex-cex");
    expect(routeTypeOf("cex", "cex")).toBe("cex-cex");
  });
});

describe("buildScanData routes", () => {
  it("builds routes between supported venues, long on the lower rate", () => {
    const m = btc();
    const r = pair(m, "phoenix", "bulk")!;
    expect(venuesOf(m, r)).toEqual(["phoenix", "bulk"]);
    expect(r.key).toBe("coin:bitcoin|phoenix>bulk");
    expect(r.type).toBe("dex-dex");
    // (0.002% − 0.001%) an hour × 8 = 0.008% per 8h; × 1,095 = 8.76% APR.
    expect(r.spread8h).toBeCloseTo(0.00008, 12);
    expect(r.grossApr).toBeCloseTo(0.0876, 10);
    expect(venuesOf(m, pair(m, "pacifica", "backpack-futures")!)).toEqual(["backpack-futures", "pacifica"]);
  });

  it("builds routes between a supported venue and any other tracked DEX or CEX", () => {
    const m = btc();
    expect(pair(m, "phoenix", "binance_futures")).toMatchObject({ type: "dex-cex", key: "coin:bitcoin|phoenix>binance_futures" });
    expect(pair(m, "bulk", "hyperliquid")).toMatchObject({ type: "dex-dex", key: "coin:bitcoin|bulk>hyperliquid" });
    expect(pair(m, "backpack-futures", "bybit")).toMatchObject({ type: "cex-cex", key: "coin:bitcoin|backpack-futures>bybit" });
  });

  it("never builds a route without a supported venue (Binance ↔ Bybit, Hyperliquid ↔ Lighter)", () => {
    const m = btc();
    expect(pair(m, "binance_futures", "bybit")).toBeUndefined();
    expect(pair(m, "hyperliquid", "lighter")).toBeUndefined();
    // 9 legs: every pair (36) but the 10 among the 5 other venues.
    expect(m.legs).toHaveLength(9);
    expect(m.routes).toHaveLength(26);
    expect(m.routes.every((r) => venuesOf(m, r).some((v) => ["phoenix", "bulk", "pacifica", "backpack-futures"].includes(v)))).toBe(true);
    // CEX ↔ CEX only ever with Backpack as one leg.
    expect(m.routes.filter((r) => r.type === "cex-cex").every((r) => venuesOf(m, r).includes("backpack-futures"))).toBe(true);
  });

  it("handles negative funding: the leg paid to be long is the long", () => {
    const m = btc();
    const r = pair(m, "backpack-futures", "phoenix")!;
    expect(venuesOf(m, r)).toEqual(["backpack-futures", "phoenix"]);
    // 0.001% − (−0.001%) = 0.002% an hour: 0.016% per 8h, 17.52% APR.
    expect(r.spread8h).toBeCloseTo(0.00016, 12);
    expect(r.grossApr).toBeCloseTo(0.1752, 10);
  });

  it("still builds a route on equal rates, with a spread of 0", () => {
    const r = pair(btc(), "phoenix", "pacifica")!;
    expect(r.spread8h).toBe(0);
    expect(r.grossApr).toBe(0);
  });

  it("normalises 8-hour, 4-hour and 1-hour rates to the same hourly unit before comparing", () => {
    const m = btc();
    const leg = (id: string) => m.legs.find((l) => l.venueId === id)!;
    expect(leg("binance_futures")).toMatchObject({ intervalHours: 8, ratePerInterval: 0.0008 });
    expect(leg("binance_futures").hourlyRate).toBeCloseTo(0.0001, 12);
    expect(leg("edgex")).toMatchObject({ intervalHours: 4 });
    expect(leg("edgex").hourlyRate).toBeCloseTo(0.00005, 12);
    expect(leg("hyperliquid").hourlyRate).toBeCloseTo(0.00003, 12);
    // Phoenix 0.001%/h vs Binance 0.01%/h: 0.072% per 8h (Binance's 0.08% per 8h minus Phoenix's 0.008%).
    expect(pair(m, "phoenix", "binance_futures")!.spread8h).toBeCloseTo(0.00072, 12);
    expect(per8hRate(leg("edgex").hourlyRate)).toBeCloseTo(0.0004, 12);
  });

  it("labels each rate's source: the venue's own API or CoinGecko", () => {
    const m = scan(BTC_SOLANA, BTC_OTHER, { venueRated: [historyKey("phoenix", "BTC")] }).markets[0];
    const source = (id: string) => m.legs.find((l) => l.venueId === id)!.source;
    expect([source("phoenix"), source("bulk"), source("binance_futures")]).toEqual(["venue", "coingecko", "coingecko"]);
  });

  it("leaves out markets without a verified interval and CoinGecko's 0 (no reading)", () => {
    const m = scan(BTC_SOLANA, [...BTC_OTHER, ticker("gate_futures", "BTC_USDT", "bitcoin", 0.01), ticker("dydx_chain", "BTC-USD", "bitcoin", 0)]).markets[0];
    expect(m.legs.map((l) => l.venueId)).not.toContain("gate_futures");
    expect(m.legs.map((l) => l.venueId)).not.toContain("dydx_chain");
  });

  it("keeps one leg per venue: its deepest market", () => {
    const usdc = ticker("binance_futures", "BTCUSDC", "bitcoin", 0.01, { openInterestUsd: 1_000_000 });
    const m = scan(BTC_SOLANA, [...BTC_OTHER, usdc]).markets[0];
    expect(m.legs.filter((l) => l.venueId === "binance_futures").map((l) => l.symbol)).toEqual(["BTCUSDT"]);
  });

  it("lists only assets a supported venue lists", () => {
    const data = scan(BTC_SOLANA, [...BTC_OTHER, ticker("binance_futures", "ETHUSDT", "ethereum", 0.01)]);
    expect(data.markets.map((m) => m.key)).toEqual(["coin:bitcoin"]);
    expect(data.venues.find((v) => v.id === "binance_futures")).toMatchObject({ markets: 1, kind: "cex", supported: false, source: "coingecko" });
    expect(data.venues.find((v) => v.id === "phoenix")).toMatchObject({ markets: 1, kind: "dex", supported: true, source: "venue" });
  });
});

describe("contracts", () => {
  it("reads contract multipliers from CoinGecko's symbols (11 Dec 2026)", () => {
    const cases: [string, number][] = [
      ["1000BONKUSDT", 1000],
      ["1000BONK_USDT", 1000],
      ["KBONK_USDC_PERP", 1000],
      ["KBONK-PERP_USDC", 1000],
      ["KPEPE-USD", 1000],
      ["kPEPE-USD", 1000],
      ["KBONK", 1000],
      ["1000000MOGUSDT", 1_000_000],
      ["1MBABYDOGEUSDT", 1_000_000],
      ["10000SATSUSDT", 10_000],
      ["BONK-USDT-SWAP", 1],
      ["KAITOUSDT", 1],
      ["1INCHUSDT", 1],
      ["BTCUSDT", 1],
    ];
    expect(cases.map(([s]) => [s, contractMultiplier(s)])).toEqual(cases);
  });

  it("resolves CoinGecko's 1000-unit coins to the coin only when the symbol holds that multiple", () => {
    expect(routeAssetKey("coin:1000bonk", "1000BONKUSDT")).toBe("coin:bonk");
    expect(routeAssetKey("coin:1000bonk", "KBONK")).toBe("coin:bonk");
    expect(routeAssetKey("coin:1000shib", "1000SHIB_USDC")).toBe("coin:shiba-inu");
    expect(routeAssetKey("coin:1000bonk", "BONKUSDT")).toBeNull();
    expect(routeAssetKey("coin:bonk", "BONK-USDT-SWAP")).toBe("coin:bonk");
    expect(routeAssetKey("rwa:apple", "AAPL.US_USDC_PERP")).toBe("rwa:apple");
  });

  it("reads the quote currency from the symbol", () => {
    expect(["BTCUSDT", "BTC_USDC_PERP", "BTC-USD", "BTC-USDT-SWAP", "KBONK-PERP_USDC", "BTCUSD1", "BTC"].map(quoteCurrency)).toEqual([
      "USDT",
      "USDC",
      "USD",
      "USDT",
      "USDC",
      "USD1",
      null,
    ]);
  });

  const BONK = asset("coin:1000bonk", "1000BONK", "1000BONK");
  const BONK_COIN = asset("coin:bonk", "BONK", "Bonk");
  // Prices are per contract; real BONK contracts trade under $0.01 (CoinGecko shows "0.0"), so these are scaled up to have a basis.
  const bonk = () =>
    scan(
      [
        solana("phoenix", "KBONK", BONK, 0.00001, { priceUsd: 18.7 }),
        solana("backpack-futures", "KBONK_USDC_PERP", BONK_COIN, 0.00001, { priceUsd: 18.7 }),
      ],
      [
        ticker("binance_futures", "1000BONKUSDT", "1000bonk", 0.08, { priceUsd: 18.75 }),
        ticker("okex_swap", "BONK-USDT-SWAP", "bonk", 0.08, { priceUsd: 18.7 }),
      ]
    ).markets;

  it("matches Phoenix's KBONK (coin 1000bonk), Backpack's KBONK (bonk) and Binance's 1000BONKUSDT as one asset", () => {
    const markets = bonk();
    expect(markets.map((m) => m.key)).toEqual(["coin:bonk"]);
    expect(markets[0].asset).toMatchObject({ key: "coin:bonk", symbol: "BONK", name: "Bonk" });
    expect(markets[0].legs.map((l) => [l.venueId, l.multiplier])).toEqual(
      expect.arrayContaining([
        ["phoenix", 1000],
        ["backpack-futures", 1000],
        ["binance_futures", 1000],
      ])
    );
  });

  it("works out the basis per underlying unit, multipliers removed, and says when quote currencies differ", () => {
    const m = bonk()[0];
    const r = pair(m, "backpack-futures", "binance_futures")!;
    expect(m.legs.find((l) => l.venueId === "binance_futures")!.priceUsd).toBeCloseTo(0.01875, 12);
    // (0.01875 − 0.0187) ÷ 0.0187 = +0.267%.
    expect(r.basis).toBeCloseTo(0.05 / 18.7, 10);
    expect(r.summary).toContain("prices in USDC on Backpack and USDT on Binance");
    // Funding is a share of notional: the multiplier leaves the rate alone (0.08% per 8h = 0.01% an hour).
    expect(m.legs.find((l) => l.venueId === "binance_futures")!.hourlyRate).toBeCloseTo(0.0001, 12);
  });

  it("builds no route between contracts of different sizes (OKX's BONK per coin vs 1000-coin contracts)", () => {
    const m = bonk()[0];
    expect(m.legs.map((l) => l.venueId)).toContain("okex_swap");
    expect(pair(m, "phoenix", "okex_swap")).toBeUndefined();
  });

  it("has no basis when a price is under $10 (CoinGecko rounds prices to 2 decimals)", () => {
    const m = scan([solana("phoenix", "WIF", WIF, 0.00001, { priceUsd: 0.12 })], [ticker("hyperliquid", "WIF-USD", "dogwifcoin", 0.003, { priceUsd: 0.12 })]).markets[0];
    expect(m.routes[0].basis).toBeNull();
  });
});

describe("hedgeable", () => {
  it("is hedgeable with ranked venues, fresh data and both legs above the liquidity minimums", () => {
    const r = pair(btc(), "phoenix", "binance_futures")!;
    expect(r).toMatchObject({ hedgeable: true, notHedgeable: [] });
  });

  it("says why not: thin leg, rounded rates, stale data", () => {
    const thin = scan(
      [solana("phoenix", "BTC", BTC, 0.00001, { openInterestUsd: 50_000, volume24hUsd: 20_000 })],
      [ticker("binance_futures", "BTCUSDT", "bitcoin", 0.08)]
    ).markets[0].routes[0];
    expect(thin.hedgeable).toBe(false);
    expect(thin.notHedgeable).toEqual(["Open interest $50k on Phoenix (needs $100k).", "24h volume $20k on Phoenix (needs $100k)."]);
    expect(thin.warnings).toContain("lowLiquidity");

    const rounded = pair(btc({ statuses: { lighter: "lowPrecision" } }), "phoenix", "lighter")!;
    expect(rounded.notHedgeable).toEqual(["Lighter rounds its hourly funding rates (no finer than ±0.44% APR)."]);

    const stale = btc({ otherFetchedAt: NOW_MS - 2 * HOUR_MS });
    const r = pair(stale, "phoenix", "binance_futures")!;
    expect(r.notHedgeable).toEqual(["Binance's funding data is stale."]);
    expect(r.warnings).toContain("staleData");
    expect(r.failed.map((f) => f.check)).toContain("stale");
    // Routes between supported venues read fresh data.
    expect(pair(stale, "phoenix", "bulk")!.hedgeable).toBe(true);
  });
});

describe("grades", () => {
  const weeks = { [historyKey("phoenix", "BTC")]: flat(0.00001), [historyKey("binance_futures", "BTCUSDT")]: flat(0.0001) };

  it("grades a route from its aligned spread history, thinner leg and both legs' fees", () => {
    const r = pair(btc({ weeks }), "phoenix", "binance_futures")!;
    expect(r).toMatchObject({ grade: "A", status: "graded", failed: [], persistence: { positiveHours: 168, hours: 168 } });
    expect(r.summary).toBe("Spread favoured this direction 168 of 168 hours, open interest $5M on the thinner leg, price basis 0.00%");
    // Taker fees twice on each leg: 2 × 3.5 (Phoenix) + 2 × 5 (Binance) = 17 bps.
    expect(r.feesBps).toBe(17);
    // 7 days at 0.009% an hour on $1,000: $15.12; fees $1.70; net $13.42.
    expect(r.example7d!.fundingUsd).toBeCloseTo(15.12, 10);
    expect(r.example7d!.feesUsd).toBeCloseTo(1.7, 10);
    expect(r.example7d!.netUsd).toBeCloseTo(13.42, 10);
    expect(r.volatilityApr).toBeCloseTo(0, 10);
  });

  it("never grades without enough history, and has no 7-day example then", () => {
    const r = pair(btc(), "phoenix", "binance_futures")!;
    expect(r).toMatchObject({ grade: null, status: "building", persistence: null, volatilityApr: null, example7d: null });
    expect(r.warnings).toContain("limitedHistory");
    expect(r.summary).toMatch(/^Collecting history: 0 of 168 hours of spread history/);
  });

  it("flags funding that flipped on a leg in the last day", () => {
    const week = flat(-0.00001);
    week[168 - 1 - 24] = 0.00002; // a day ago Backpack's longs paid
    const r = pair(btc({ weeks: { [historyKey("backpack-futures", "BTC_USDC_PERP")]: week } }), "backpack-futures", "phoenix")!;
    expect(r.warnings).toContain("fundingFlipped");
    expect(r.failed).toContainEqual({ check: "flipped", reason: "Funding changed direction on Backpack in the last day." });
  });

  it("flags a closed US market on stocks", () => {
    const saturday = new Date("2026-12-12T15:00:00Z");
    const m = scan(
      [solana("backpack-futures", "AAPL.US_USDC_PERP", AAPL, 0.00001, { priceUsd: 250 })],
      [ticker("kraken_futures", "PF_AAPLXUSD", "", 0.002, { coinId: null, rwaId: "apple", priceUsd: 250 })],
      { now: saturday }
    ).markets[0];
    expect(m).toMatchObject({ category: "stocks", marketClosed: true });
    expect(m.routes[0].warnings).toContain("marketClosed");
  });
});

describe("selection", () => {
  const m = btc();
  const all = defaultSelection(scan(BTC_SOLANA, BTC_OTHER).venues);

  it("selects every venue by default", () => {
    expect(all.supported).toEqual(["phoenix", "pacifica", "bulk", "backpack-futures"].filter((id) => all.supported.includes(id)));
    expect(all.supported).toHaveLength(4);
    expect(all.comparison).toContain("binance_futures");
    expect(all.comparison).not.toContain("phoenix");
    expect(selectRoutes(m, all)).toHaveLength(26);
  });

  it("drops routes through a deselected venue", () => {
    const noBulk = selectRoutes(m, { ...all, supported: all.supported.filter((id) => id !== "bulk") });
    expect(noBulk.some((r) => venuesOf(m, r).includes("bulk"))).toBe(false);
    const noBinance = selectRoutes(m, { ...all, comparison: all.comparison.filter((id) => id !== "binance_futures") });
    expect(noBinance.some((r) => venuesOf(m, r).includes("binance_futures"))).toBe(false);
  });

  it("selects whole groups: only DEX comparison venues, or no comparison venue at all", () => {
    const dexOnly: VenueSelection = { ...all, comparison: all.comparison.filter((id) => exchangeKindOf(id) === "dex") };
    const others = selectRoutes(m, dexOnly).flatMap((r) => venuesOf(m, r)).filter((id) => !all.supported.includes(id));
    expect(new Set(others)).toEqual(new Set(["hyperliquid", "lighter", "edgex"]));
    // Only supported venues: the 6 routes among the 4.
    expect(selectRoutes(m, { ...all, comparison: [] })).toHaveLength(6);
    // No supported venue selected: no route at all.
    expect(selectRoutes(m, { supported: [], comparison: all.comparison })).toEqual([]);
  });

  it("rejects a route without a supported venue even when one is handed to it", () => {
    const binance = m.legs.findIndex((l) => l.venueId === "binance_futures");
    const bybit = m.legs.findIndex((l) => l.venueId === "bybit");
    const forged: ScanMarket = { ...m, routes: [{ ...m.routes[0], key: "forged", long: bybit, short: binance }] };
    expect(selectRoutes(forged, all)).toEqual([]);
  });
});

describe("scanRows", () => {
  const weeks = { [historyKey("phoenix", "BTC")]: flat(0.00001), [historyKey("binance_futures", "BTCUSDT")]: flat(0.0001) };
  // WIF pays far more but its Phoenix market is thin.
  const data = scan(
    [...BTC_SOLANA, solana("phoenix", "WIF", WIF, 0.001, { openInterestUsd: 40_000, volume24hUsd: 30_000, priceUsd: 0.12 })],
    [...BTC_OTHER, ticker("hyperliquid", "WIF-USD", "dogwifcoin", -0.01, { openInterestUsd: 2_000_000, priceUsd: 0.12 })],
    { weeks }
  );
  const selection = defaultSelection(data.venues);
  // Every route, whatever its Gross APR, unless a test sets the minimum.
  const rows = (sort: ScanSortKey, filters: Partial<ScanFilters> = {}) =>
    scanRows(data.markets, { selection, filters: { ...DEFAULT_SCAN_FILTERS, hedgeableOnly: false, minApr: -Infinity, showOutliers: true, ...filters }, sort });
  const keys = (sort: ScanSortKey, filters?: Partial<ScanFilters>) => rows(sort, filters).map((r) => r.market.key);

  it("ranks hedgeable routes with grade A or B first by default, never a thin market for its high funding", () => {
    const view = rows("spread");
    expect(view.map((r) => r.market.key)).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
    // BTC's best route: the graded A route, ahead of wider but ungraded ones (Phoenix ↔ Binance, not Backpack ↔ Binance).
    expect(view[0].best.key).toBe("coin:bitcoin|phoenix>binance_futures");
    expect(view[0].routes[0]).toBe(view[0].best);
    // WIF's spread: (0.1% − (−0.01%)) per hour, far above BTC's.
    expect(view[1].best.grossApr).toBeGreaterThan(view[0].best.grossApr);
  });

  it("ranks an ungraded route with a closed market or a flipped rate below a clean one, however wide its spread", () => {
    const btc = data.markets.find((m) => m.key === "coin:bitcoin")!;
    const ungraded = (key: string, spread8h: number, warnings: RouteWarning[]): ScanMarket => ({
      ...btc,
      key,
      asset: { ...btc.asset, key, symbol: key },
      routes: btc.routes.map((r) => ({ ...r, key: `${key}|${r.key}`, marketKey: key, hedgeable: true, grade: null, status: "building", spread8h, grossApr: spread8h * 1095, warnings })),
    });
    const markets = [
      ungraded("WIDE", 0.002, ["marketClosed", "limitedHistory"]),
      ungraded("FLIP", 0.0015, ["fundingFlipped", "limitedHistory"]),
      ungraded("CLEAN", 0.0005, ["limitedHistory"]),
    ];
    const view = scanRows(markets, { selection, filters: { ...DEFAULT_SCAN_FILTERS, showOutliers: true }, sort: "spread" });
    expect(view.map((r) => r.market.key)).toEqual(["CLEAN", "WIDE", "FLIP"]);
  });

  it("hides markets without a hedgeable route when 'Hedgeable only' is on", () => {
    expect(keys("spread", { hedgeableOnly: true })).toEqual(["coin:bitcoin"]);
  });

  it("sorts by highest and lowest Gross APR, risk, liquidity, open interest, volume and name", () => {
    expect(keys("aprDesc")).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
    // Lowest: BTC's Phoenix ↔ Pacifica route at 0.
    expect(rows("aprAsc")[0].best.grossApr).toBe(0);
    expect(keys("aprAsc")).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
    expect(keys("risk")).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
    expect(rows("risk")[0].best.grade).toBe("A");
    expect(keys("liquidity")).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
    expect(keys("openInterest")).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
    expect(keys("volume")).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
    expect(keys("asset")).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
  });

  it("filters by route type, category and search (including venue symbols)", () => {
    expect(rows("spread", { routeType: "cex-cex" })[0].routes.every((r) => r.type === "cex-cex")).toBe(true);
    expect(keys("spread", { category: "stocks" })).toEqual([]);
    expect(keys("spread", { query: " dogwif " })).toEqual(["coin:dogwifcoin"]);
    expect(keys("spread", { query: "btc_usdc_perp" })).toEqual(["coin:bitcoin"]);
  });

  it("lists only routes at or above the minimum Gross APR, 15% by default", () => {
    expect(DEFAULT_SCAN_FILTERS.minApr).toBe(0.15);
    const byDefault = scanRows(data.markets, { selection, filters: { ...DEFAULT_SCAN_FILTERS, hedgeableOnly: false }, sort: "aprAsc" });
    expect(byDefault.length).toBeGreaterThan(0);
    expect(byDefault.every((r) => r.routes.every((route) => route.grossApr >= 0.15))).toBe(true);
    // BTC's Phoenix ↔ BULK route (8.76%) is under 15%, so it's gone; Phoenix ↔ Binance (78.84%) stays.
    const btcRoutes = byDefault.find((r) => r.market.key === "coin:bitcoin")!.routes.map((r) => r.key);
    expect(btcRoutes).not.toContain("coin:bitcoin|phoenix>bulk");
    expect(btcRoutes).toContain("coin:bitcoin|phoenix>binance_futures");
  });

  it("picks each market's best route among those meeting the minimum, and drops markets with none", () => {
    // Lowest Gross APR first: without a minimum BTC's best is the 0% route; at 50% it's the lowest route paying 50% or more.
    expect(rows("aprAsc")[0].best.grossApr).toBe(0);
    const atHalf = rows("aprAsc", { minApr: 0.5 }).find((r) => r.market.key === "coin:bitcoin")!;
    expect(atHalf.best.grossApr).toBeGreaterThanOrEqual(0.5);
    expect(atHalf.best).toBe(atHalf.routes[0]);
    expect(Math.min(...atHalf.routes.map((r) => r.grossApr))).toBe(atHalf.best.grossApr);
    // A minimum no route meets lists nothing.
    expect(rows("spread", { minApr: 1_000 })).toEqual([]);
  });

  it("never lists a negative spread under a positive minimum", () => {
    const btc = data.markets.find((m) => m.key === "coin:bitcoin")!;
    const negative: ScanMarket = { ...btc, routes: btc.routes.map((r) => ({ ...r, spread8h: -0.0002, grossApr: -0.0002 * 1095 })) };
    expect(scanRows([negative], { selection, filters: { ...DEFAULT_SCAN_FILTERS, hedgeableOnly: false, minApr: 0.0001 }, sort: "spread" })).toEqual([]);
    expect(scanRows([negative], { selection, filters: { ...DEFAULT_SCAN_FILTERS, hedgeableOnly: false, minApr: 0 }, sort: "spread" })).toEqual([]);
    expect(scanRows([negative], { selection, filters: { ...DEFAULT_SCAN_FILTERS, hedgeableOnly: false, minApr: -1 }, sort: "spread" })).toHaveLength(1);
  });

  it("hides routes above 100% Gross APR unless outliers are shown", () => {
    const btc = data.markets.find((m) => m.key === "coin:bitcoin")!;
    const at = (grossApr: number): ScanMarket => ({ ...btc, routes: btc.routes.map((r) => ({ ...r, spread8h: grossApr / 1095, grossApr })) });
    const listed = (market: ScanMarket, showOutliers: boolean) =>
      scanRows([market], { selection, filters: { ...DEFAULT_SCAN_FILTERS, hedgeableOnly: false, minApr: 0, showOutliers }, sort: "spread" }).length;
    expect(listed(at(1), false)).toBe(1);
    expect(listed(at(9.1), false)).toBe(0);
    expect(listed(at(9.1), true)).toBe(1);
    expect(isOutlierRoute({ grossApr: 1 })).toBe(false);
    expect(isOutlierRoute({ grossApr: 1.0001 })).toBe(true);
  });

  it("keeps rows already shown in place on a background refresh", () => {
    const view = rows("spread");
    expect(stableScanOrder(["coin:dogwifcoin"], view).map((r) => r.market.key)).toEqual(["coin:dogwifcoin", "coin:bitcoin"]);
    expect(stableScanOrder(["coin:gone", "coin:bitcoin"], view).map((r) => r.market.key)).toEqual(["coin:bitcoin", "coin:dogwifcoin"]);
  });
});

describe("wire format", () => {
  /** Every number to 6 significant digits, the wire's rounding. */
  const normalised = (x: unknown) =>
    JSON.parse(JSON.stringify(x, (_k, v: unknown) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(6)) : v)));

  it("decodes what it encodes, apart from rounding", () => {
    const week = flat(-0.00001);
    week[168 - 1 - 24] = 0.00002;
    const weeks = {
      [historyKey("phoenix", "BTC")]: flat(0.00001),
      [historyKey("binance_futures", "BTCUSDT")]: flat(0.0001),
      [historyKey("backpack-futures", "BTC_USDC_PERP")]: week,
    };
    const BONK = asset("coin:bonk", "BONK", "Bonk");
    const built = scan(
      [
        ...BTC_SOLANA,
        solana("phoenix", "WIF", WIF, 0.001, { openInterestUsd: 40_000, volume24hUsd: 30_000, priceUsd: 0.12 }),
        solana("backpack-futures", "KBONK_USDC_PERP", BONK, 0.00001, { priceUsd: 18.7 }),
        solana("backpack-futures", "AAPL.US_USDC_PERP", AAPL, 0.00001, { priceUsd: 250 }),
      ],
      [
        ...BTC_OTHER,
        ticker("hyperliquid", "WIF-USD", "dogwifcoin", -0.01, { priceUsd: 0.12 }),
        ticker("binance_futures", "1000BONKUSDT", "1000bonk", 0.08, { priceUsd: 18.75 }),
        ticker("kraken_futures", "PF_AAPLXUSD", "", 0.002, { coinId: null, rwaId: "apple", priceUsd: 250.5 }),
      ],
      { weeks, statuses: { lighter: "lowPrecision" }, otherFetchedAt: NOW_MS - 2 * HOUR_MS }
    );
    const data = { fetchedAt: NOW_MS, historyAt: NOW_MS - HOUR_MS, venues: built.venues, markets: built.markets.map((m) => ({ ...m, median: { medianApr: 0.123456789, venues: 5 } })) };
    expect(data.markets.flatMap((m) => m.routes).some((r) => r.grade !== null && r.basis !== null && r.failed.length > 0)).toBe(true);
    const wire = decodeScanData(JSON.parse(JSON.stringify(encodeScanData(data))));
    expect(normalised(wire)).toEqual(normalised(data));
  });
});
