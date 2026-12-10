import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import type { IntervalTicker } from "./funding-intervals";
import { toMarkets } from "./discover-model";
import {
  bestPairs,
  buildSpotRows,
  DATA_DELAYED_AFTER_MS,
  filterRows,
  isDataDelayed,
  isSpotLegVerified,
  pairCandidates,
  SPOT_PRICE_MAX_DEVIATION,
  topPair,
  topSpotRow,
  xstockCoinId,
  type PairMarket,
  type PairUniverse,
  type PairVenue,
  type RowFilters,
} from "./scanner-model";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "./spot-quotes";
import { historyKey, isSolanaVenue, venueById, VENUES } from "./venues";

// Test inputs shaped like CoinGecko responses; values chosen for hand-checkable sums.
const DEEP = { openInterestUsd: 5_000_000, volume24hUsd: 5_000_000 };
function ticker(venueId: string, symbol: string, ids: { coinId?: string; rwaId?: string }, pctPerHour: number, extra: Partial<IntervalTicker> = {}): IntervalTicker {
  return {
    venueId,
    symbol,
    indexId: symbol,
    coinId: ids.coinId ?? null,
    rwaId: ids.rwaId ?? null,
    fundingRatePercent: pctPerHour,
    spreadPercent: null,
    priceUsd: 1,
    fundingIntervalHours: 1,
    takerFeeBps: venueById(venueId)?.takerFeeBps ?? 0,
    ...DEEP,
    ...extra,
  };
}
const coins: Record<string, AssetInfo> = {
  jup: { symbol: "JUP", name: "Jupiter", image: "https://img/jup.png" },
  bonk: { symbol: "BONK", name: "Bonk", image: "https://img/bonk.png" },
  sol: { symbol: "SOL", name: "Solana", image: "https://img/sol.png" },
};
const rwas: Record<string, RwaInfo> = {
  nvidia: { symbol: "NVDA", name: "Nvidia", image: "https://img/nvda.png", assetType: "stock" },
};
// 0.006 %/h = 52.56% APR.
const markets = toMarkets(
  [
    ticker("phoenix", "JUP", { coinId: "jup" }, 0.006, { priceUsd: 0.2002 }),
    ticker("backpack-futures", "JUP_USDC_PERP", { coinId: "jup" }, 0.001, { spreadPercent: 0.05, priceUsd: 0.2 }),
    ticker("bulk", "SOL-USD", { coinId: "sol" }, -0.002),
    ticker("phoenix", "SOL", { coinId: "sol" }, 0.004),
    ticker("phoenix", "BONK", { coinId: "bonk" }, 0.003),
    ticker("phoenix", "NVDA", { rwaId: "nvidia" }, 0.002, { openInterestUsd: 50_000 }),
  ],
  coins,
  rwas
);

const TUESDAY_NOON_ET = new Date("2026-12-08T17:00:00Z");
const SATURDAY = new Date("2026-12-12T17:00:00Z");
const NOW_S = TUESDAY_NOON_ET.getTime() / 1000;
// Solana token per asset, from CoinGecko. BONK has none.
const MINTS = { "coin:jup": "JUPmint", "coin:sol": "SOLmint", "rwa:nvidia": "NVDAxmint" };
function quote(mint: string, costBps: number, spotPriceUsd: number, perpPriceUsd: number, extra: Partial<SpotQuote> = {}): SpotQuote {
  return { costBps, quotedAt: NOW_S - 600, mint, spotPriceUsd, perpPriceUsd, verified: true, ...extra };
}
const QUOTES: Record<string, SpotQuote> = {
  "coin:jup": quote("JUPmint", 18.5, 0.2005, 0.2002),
  // Quoted for a mint CoinGecko no longer lists for SOL.
  "coin:sol": quote("OLDmint", 10, 60, 60),
  "rwa:nvidia": quote("NVDAxmint", 10, 129, 128.5),
};
const steadyWeek = Array.from({ length: 168 }, () => 0.00006);
const WEEKS = { [historyKey("phoenix", "JUP")]: steadyWeek, [historyKey("phoenix", "NVDA")]: steadyWeek };
const input = { markets, weeks: WEEKS, quotes: QUOTES, spotMints: MINTS, now: TUESDAY_NOON_ET };

const rows = buildSpotRows(input);
const row = (symbol: string) => rows.find((r) => r.symbol === symbol)!;

describe("buildSpotRows", () => {
  it("lists only Phoenix markets whose Jupiter token passed the checks, best net APR first", () => {
    // Backpack's JUP: not Phoenix. SOL: stale mint. BONK: no Solana token.
    expect(rows.map((r) => `${r.venue.id}:${r.symbol}`)).toEqual(["phoenix:JUP", "phoenix:NVDA"]);
  });

  it("ranks by net APR alone, even above a market whose risk is already graded", () => {
    // JUP has no history yet (building); NVDA is graded B. JUP still pays more after fees.
    const mixed = buildSpotRows({ ...input, weeks: { [historyKey("phoenix", "NVDA")]: steadyWeek } });
    expect(mixed.map((r) => `${r.symbol}:${r.status}`)).toEqual(["JUP:building", "NVDA:graded"]);
  });

  it("prices fees in bps from Phoenix's fee, spread and the stored Jupiter round trip", () => {
    // Phoenix: 7 bps + no reported spread + 18.5 bps spot = 25.5 bps.
    expect(row("JUP").feesBps).toBeCloseTo(25.5, 9);
    // $2.55 of fees ÷ $1.44 a day on $1,000.
    expect(row("JUP").breakEvenDays).toBeCloseTo(2.55 / 1.44, 9);
    expect(row("JUP").netApr).toBeCloseTo(((10.08 - 2.55) / 1000) * (365 / 7), 9);
    // Return on capital: the same over the $2,000 the hedge ties up (spot + USDC margin).
    expect(row("JUP").returnOnCapital).toBeCloseTo(((10.08 - 2.55) / 2000) * (365 / 7), 9);
  });

  it("grades a market with 7 days of history", () => {
    expect(row("JUP")).toMatchObject({ grade: "A", status: "graded" });
  });

  it("shows 'building' while a market has under 7 days of history", () => {
    const fresh = buildSpotRows({ ...input, weeks: {} });
    expect(fresh.find((r) => r.symbol === "JUP")).toMatchObject({ grade: null, status: "building" });
  });

  it("flags thin books and closed US markets, and fails their checks", () => {
    // $50,000 open interest is under the liquidity check's minimum.
    expect(row("NVDA").flags).toEqual(["thinBook"]);
    expect(row("NVDA").grade).toBe("B");
    const weekend = buildSpotRows({ ...input, now: SATURDAY, quotes: { ...QUOTES, "rwa:nvidia": quote("NVDAxmint", 10, 129, 128.5, { quotedAt: SATURDAY.getTime() / 1000 - 600 }) } });
    const nvda = weekend.find((r) => r.symbol === "NVDA")!;
    expect(nvda.flags).toEqual(["thinBook", "marketClosed"]);
    expect(nvda.grade).toBe("C");
  });

  it("flags funding that changed sign since the snapshot a day ago", () => {
    const flipped = buildSpotRows({ ...input, dayAgoRates: { "phoenix|JUP": -0.00001 } });
    expect(flipped.find((r) => r.symbol === "JUP")!.flags).toEqual(["fundingFlipped"]);
  });

  it("grades with the CoinGecko checks and explains the grade in plain words", () => {
    const checked = buildSpotRows({
      ...input,
      checkInputs: {
        // JUP pays 52.56% against a 10% median (Phoenix only) with $3.1M of exit liquidity.
        "coin:jup": { median: { medianApr: 0.1, venues: 7 }, liquidityUsd: 3_100_000, markUsd: 0.2002, spotUsd: 0.2, rwaUsd: null },
      },
    });
    const jup = checked.find((r) => r.symbol === "JUP")!;
    expect(jup.checks.lasting?.verdict).toBe("phoenixOnly");
    expect(jup.grade).toBe("B");
    expect(jup.failed.map((f) => f.check)).toEqual(["lasting"]);
    expect(jup.summary).toBe("B: funding paid 7 of 7 days, Phoenix only, exit liquidity $3.1M, entry basis +0.10%");
    // Without CoinGecko data the checks are left out, not failed.
    expect(row("JUP")).toMatchObject({ grade: "A", summary: "A: funding paid 7 of 7 days" });
  });

  it("links Phoenix's market page", () => {
    expect(row("JUP").marketUrl).toBe("https://www.phoenix.trade/JUP");
  });
});

describe("isSpotLegVerified", () => {
  const good = quote("JUPmint", 18.5, 0.2005, 0.2002);
  const check = (q: SpotQuote | undefined, mint: string | undefined = "JUPmint", now = NOW_S) => isSpotLegVerified(q, mint, now);

  it("accepts a fresh, verified quote for the current mint at the perp's price", () => {
    expect(check(good)).toBe(true);
  });

  it("rejects a missing quote or a coin without a Solana token", () => {
    expect(check(undefined)).toBe(false);
    expect(isSpotLegVerified(good, undefined, NOW_S)).toBe(false);
  });

  it("rejects a quote for a different mint than the coin's current one", () => {
    expect(check(good, "OTHERmint")).toBe(false);
  });

  it("rejects tokens Jupiter doesn't verify", () => {
    expect(check({ ...good, verified: false })).toBe(false);
  });

  it("rejects a token whose price doesn't track the perp (more than 5% apart)", () => {
    const at = (spot: number) => check({ ...good, spotPriceUsd: spot, perpPriceUsd: 100 });
    expect(SPOT_PRICE_MAX_DEVIATION).toBe(0.05);
    expect(at(105)).toBe(true);
    expect(at(95)).toBe(true);
    expect(at(105.01)).toBe(false);
    expect(at(94.99)).toBe(false);
    expect(check({ ...good, spotPriceUsd: null })).toBe(false);
  });

  it("rejects quotes older than the maximum age", () => {
    expect(check({ ...good, quotedAt: NOW_S - SPOT_QUOTE_MAX_AGE_SECONDS })).toBe(true);
    expect(check({ ...good, quotedAt: NOW_S - SPOT_QUOTE_MAX_AGE_SECONDS - 1 })).toBe(false);
  });
});

describe("topSpotRow", () => {
  it("is the scanner's first coin, or first TradFi market, that pays after fees", () => {
    expect(topSpotRow(rows, "coin")?.symbol).toBe("JUP");
    expect(topSpotRow(rows, "rwa")?.symbol).toBe("NVDA");
  });

  it("is null when nothing pays after fees", () => {
    expect(topSpotRow(rows.map((r) => ({ ...r, netApr: -0.01 })), "coin")).toBeNull();
  });
});

describe("filterRows", () => {
  const all: RowFilters = { query: "", marketType: "all", watchlist: null };

  it("searches symbol and name, ignoring case", () => {
    expect(filterRows(rows, { ...all, query: "jupit" }).map((r) => r.asset.symbol)).toEqual(["JUP"]);
    expect(filterRows(rows, { ...all, query: "nvda" })).toHaveLength(1);
  });

  it("splits crypto from TradFi", () => {
    expect(filterRows(rows, { ...all, marketType: "tradfi" }).map((r) => r.asset.symbol)).toEqual(["NVDA"]);
    expect(filterRows(rows, { ...all, marketType: "crypto" }).map((r) => r.asset.symbol)).toEqual(["JUP"]);
  });

  it("keeps only starred coins when watchlist-only is on", () => {
    expect(filterRows(rows, { ...all, watchlist: ["rwa:nvidia"] }).map((r) => r.asset.symbol)).toEqual(["NVDA"]);
    expect(filterRows(rows, { ...all, watchlist: [] })).toEqual([]);
  });
});

describe("perp + perp pairs", () => {
  // Hourly rates as fractions; every market $5M deep unless said otherwise.
  const universe = (markets: PairMarket[], weeks: Record<string, (number | null)[]> = {}): PairUniverse => ({
    assets: {
      "coin:solana": { key: "coin:solana", kind: "coin", symbol: "SOL", name: "Solana", image: "https://img/sol.png", marketClosed: null },
      "coin:jup": { key: "coin:jup", kind: "coin", symbol: "JUP", name: "Jupiter", image: "https://img/jup.png", marketClosed: null },
    },
    markets,
    candidates: pairCandidates(markets, isSolanaVenue, weeks),
  });
  const market = (venue: string, asset: string, hourlyRate: number, extra: Partial<PairMarket> = {}): PairMarket => ({
    asset,
    venue,
    symbol: `${asset}-${venue}`,
    hourlyRate,
    openInterestUsd: 5_000_000,
    volume24hUsd: 5_000_000,
    spreadPercent: null,
    priceUsd: 100,
    lowPrecision: false,
    takerFeeBps: 5,
    ...extra,
  });
  const venues = Object.fromEntries(
    VENUES.map((v) => [v.id, { id: v.id, name: v.name, type: v.type, logo: null, takerFeeBps: v.takerFeeBps }])
  ) as Record<string, PairVenue>;
  const all = () => true;

  it("only pairs markets where at least one leg is on a Solana venue", () => {
    const u = universe([
      market("binance_futures", "coin:solana", 0.0001),
      market("bybit", "coin:solana", -0.0001),
      market("hyperliquid", "coin:solana", 0.00005),
      market("phoenix", "coin:solana", 0.00002),
    ]);
    const solanaLegs = u.candidates.map(([short, long]) => [u.markets[short].venue, u.markets[long].venue]);
    expect(solanaLegs.every((legs) => legs.some(isSolanaVenue))).toBe(true);
    // Binance–Bybit is the widest spread (0.0002 an hour), but has no Solana leg.
    expect(solanaLegs).not.toContainEqual(["binance_futures", "bybit"]);
    // The best pair with a Solana leg: short Phoenix, long Bybit (0.00012 an hour).
    const [row] = bestPairs(u, venues, all);
    expect([row.short.venue.id, row.long.venue.id]).toEqual(["phoenix", "bybit"]);
  });

  it("allows a pair of two Solana venues", () => {
    const u = universe([market("backpack-futures", "coin:solana", 0.0001), market("bulk", "coin:solana", 0.00001)]);
    const [row] = bestPairs(u, venues, all);
    expect([row.short.venue.type, row.long.venue.type]).toEqual(["solana", "solana"]);
  });

  it("never pairs a venue with itself and skips coins on one venue", () => {
    const u = universe([
      market("aster", "coin:solana", 0.0002, { symbol: "SOLUSDT" }),
      market("aster", "coin:solana", 0.00001, { symbol: "SOLUSD1" }),
      market("phoenix", "coin:jup", 0.0001),
    ]);
    expect(u.candidates).toEqual([]);
  });

  it("ranks by net APR after both legs' taker fees, short where funding is higher", () => {
    // Spread 0.00005 an hour (43.8% APR); fees 2 × (3.5 + 5) = 17 bps on $10,000.
    const u = universe([market("phoenix", "coin:solana", 0.00001, { takerFeeBps: 3.5 }), market("binance_futures", "coin:solana", 0.00006)]);
    const [row] = bestPairs(u, venues, all);
    expect(row.short.venue.id).toBe("binance_futures");
    expect(row.spreadApr).toBeCloseTo(0.438, 10);
    expect(row.feesBps).toBe(17);
    expect(row.netApr).toBeCloseTo(((0.00005 * 24 * 7 * 10_000 - 17) / 10_000) * (365 / 7), 10);
    // On the margin both legs tie up: $10,000 each side.
    expect(row.returnOnCapital).toBeCloseTo(((0.00005 * 24 * 7 * 10_000 - 17) / 20_000) * (365 / 7), 10);
  });

  it("re-pairs within the ticked venues, always keeping a Solana leg", () => {
    const u = universe([
      market("phoenix", "coin:solana", 0.00001),
      market("bybit", "coin:solana", 0.0002),
      market("okex_swap", "coin:solana", 0.0001),
    ]);
    expect(bestPairs(u, venues, all)[0].short.venue.id).toBe("bybit");
    expect(bestPairs(u, venues, (id) => id !== "bybit")[0].short.venue.id).toBe("okex_swap");
    expect(bestPairs(u, venues, (id) => id !== "phoenix")).toEqual([]);
  });

  it("puts deep, precise pairs first, then thin ones, and venue-rounded ones last", () => {
    const u = universe([
      market("phoenix", "coin:solana", 0.00001),
      market("lighter", "coin:solana", 0.00009, { lowPrecision: true }),
      market("phoenix", "coin:jup", 0.00001),
      market("bybit", "coin:jup", 0.00008, { openInterestUsd: 20_000 }),
    ]);
    const rows = bestPairs(u, venues, all);
    expect(rows.map((r) => [r.asset.symbol, r.flags])).toEqual([
      ["JUP", ["thinBook"]],
      ["SOL", ["lowPrecision"]],
    ]);
    // A coin's precise pair beats its wider rounded one.
    const withPrecise = universe([...u.markets.slice(0, 2), market("bybit", "coin:solana", 0.00005)]);
    expect(bestPairs(withPrecise, venues, all)[0].short.venue.id).toBe("bybit");
  });

  it("never picks a pair to check for Discover", () => {
    const rows = bestPairs(
      universe([market("phoenix", "coin:solana", 0.00001), market("bybit", "coin:solana", 0.0002), market("phoenix", "coin:jup", 0.00001), market("bybit", "coin:jup", 0.00005)]),
      venues,
      all
    );
    expect(rows[0].flags).toContain("checkBeforeTrading");
    expect(topPair(rows)?.asset.symbol).toBe("JUP");
    expect(topPair(rows.slice(0, 1))).toBeNull();
  });

  it("asks to check pairs whose spread is over 100% APR", () => {
    // 0.00012 an hour apart = 105.1% APR; 0.0001 = 87.6%.
    const wide = bestPairs(universe([market("phoenix", "coin:solana", 0.00001), market("bybit", "coin:solana", 0.00013)]), venues, all)[0];
    expect(wide.spreadApr).toBeCloseTo(1.0512, 4);
    expect(wide.flags).toContain("checkBeforeTrading");
    const normal = bestPairs(universe([market("phoenix", "coin:solana", 0.00001), market("bybit", "coin:solana", 0.00011)]), venues, all)[0];
    expect(normal.flags).not.toContain("checkBeforeTrading");
  });

  it("leaves out the price difference when the legs quote different contract sizes", () => {
    const u = universe([market("phoenix", "coin:solana", 0.00001, { priceUsd: 0.0101 }), market("binance_futures", "coin:solana", 0.0001, { priceUsd: 10.1 })]);
    expect(bestPairs(u, venues, all)[0].priceDifference).toBeNull();
  });

  it("grades a pair from the legs' aligned hourly history", () => {
    const shortWeek = Array<number | null>(168).fill(0.00006);
    const longWeek = Array<number | null>(168).fill(0.00001);
    const markets = [market("phoenix", "coin:solana", 0.00001), market("binance_futures", "coin:solana", 0.00006)];
    const u = universe(markets, {
      [historyKey("phoenix", markets[0].symbol)]: longWeek,
      [historyKey("binance_futures", markets[1].symbol)]: shortWeek,
    });
    expect(bestPairs(u, venues, all)[0].grade).toMatchObject({ grade: "A", hours: 168 });
    expect(bestPairs(universe(markets), venues, all)[0].grade.grade).toBeNull();
  });
});

describe("xstockCoinId", () => {
  it("finds the tokenized stock for a real-world asset symbol", () => {
    const xstocks = [
      { id: "nvidia-xstock", symbol: "nvdax" },
      { id: "tesla-xstock", symbol: "tslax" },
    ];
    expect(xstockCoinId("NVDA", xstocks)).toBe("nvidia-xstock");
    expect(xstockCoinId("XAU", xstocks)).toBeNull();
  });
});

describe("isDataDelayed", () => {
  it("is delayed only when data is more than 5 minutes old", () => {
    const now = 1_000_000_000;
    expect(DATA_DELAYED_AFTER_MS).toBe(5 * 60_000);
    expect(isDataDelayed(now - 5 * 60_000, now)).toBe(false);
    expect(isDataDelayed(now - 5 * 60_000 - 1, now)).toBe(true);
  });
});
