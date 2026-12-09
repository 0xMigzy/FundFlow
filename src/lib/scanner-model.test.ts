import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import type { IntervalTicker } from "./funding-intervals";
import { toMarkets } from "./discover-model";
import {
  buildPairs,
  buildSpotRows,
  DATA_DELAYED_AFTER_MS,
  filterRows,
  isDataDelayed,
  isSpotLegVerified,
  pairsBestFirst,
  SPOT_PRICE_MAX_DEVIATION,
  topSpotRow,
  toPairMarket,
  xstockCoinId,
  type RowFilters,
} from "./scanner-model";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "./spot-quotes";
import { historyKey } from "./venues";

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
    ticker("pacifica", "JUP-PERP_USDC", { coinId: "jup" }, 0.001, { spreadPercent: 0.05, priceUsd: 0.2 }),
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
    // Pacifica's JUP: not Phoenix. SOL: stale mint. BONK: no Solana token.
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

describe("buildPairs", () => {
  const pairMarkets = markets.map(toPairMarket);

  it("pairs a coin's highest and lowest rate on two different venues", () => {
    const jup = buildPairs(pairMarkets).find((p) => p.asset.symbol === "JUP")!;
    expect(jup.short.venue.id).toBe("phoenix");
    expect(jup.long.venue.id).toBe("pacifica");
    expect(jup.spreadApr).toBeCloseTo(0.5256 - 0.0876, 12);
    expect(jup.dailyUsd).toBeCloseTo((10_000 * (0.5256 - 0.0876)) / 365, 9);
    // Short leg 0.2002 vs long 0.2000: +0.1%.
    expect(jup.priceDifference).toBeCloseTo(0.001, 9);
  });

  it("pairs across all three venues and skips coins on only one", () => {
    // SOL: short Phoenix (+35%), long BULK (−17.5%). BONK and NVDA are on Phoenix only.
    expect(buildPairs(pairMarkets).map((p) => `${p.asset.symbol}:${p.short.venue.id}/${p.long.venue.id}`)).toEqual([
      "SOL:phoenix/bulk",
      "JUP:phoenix/pacifica",
    ]);
  });

  it("re-pairs within the chosen venues only", () => {
    expect(buildPairs(pairMarkets, ["phoenix", "pacifica"]).map((p) => p.asset.symbol)).toEqual(["JUP"]);
    expect(buildPairs(pairMarkets, ["phoenix"])).toEqual([]);
  });

  it("never pairs two markets on the same venue", () => {
    const sameVenue = toMarkets(
      [ticker("phoenix", "SOL", { coinId: "sol" }, 0.004), ticker("phoenix", "SOL-2", { coinId: "sol" }, -0.004)],
      coins,
      rwas
    ).map(toPairMarket);
    expect(buildPairs(sameVenue)).toEqual([]);
  });

  it("gives each coin one pair, with a unique key", () => {
    const keys = buildPairs(pairMarkets).map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("pairs TradFi markets listed on two venues", () => {
    const stocks = toMarkets(
      [ticker("phoenix", "NVDA", { rwaId: "nvidia" }, 0.003), ticker("pacifica", "NVDA-PERP_USDC", { rwaId: "nvidia" }, 0.001)],
      coins,
      rwas
    ).map(toPairMarket);
    expect(buildPairs(stocks).map((p) => p.asset.key)).toEqual(["rwa:nvidia"]);
  });
});

describe("buildPairs with thin legs", () => {
  const legs = toMarkets(
    [
      ticker("phoenix", "BONK", { coinId: "bonk" }, 0.002),
      ticker("bulk", "BONK-USD", { coinId: "bonk" }, 0.01, { openInterestUsd: 2 }),
      ticker("pacifica", "BONK-PERP_USDC", { coinId: "bonk" }, -0.001),
    ],
    coins,
    rwas
  ).map(toPairMarket);

  it("prefers a coin's best pair between deep books over a wider thin one", () => {
    const [bonk] = buildPairs(legs);
    expect([bonk.short.venue.id, bonk.long.venue.id]).toEqual(["phoenix", "pacifica"]);
    expect(bonk.flags).toEqual([]);
  });

  it("falls back to the thin pair, flagged, when the coin has no deep one", () => {
    const [bonk] = buildPairs(legs, ["bulk", "pacifica"]);
    expect(bonk.short.venue.id).toBe("bulk");
    expect(bonk.flags).toEqual(["thinBook"]);
  });
});

describe("pairsBestFirst", () => {
  it("puts unflagged pairs first, each group by spread", () => {
    const [jup] = buildPairs(markets.map(toPairMarket));
    const pairs = [
      { ...jup, key: "thin-wide", spreadApr: 0.9, flags: ["thinBook" as const] },
      { ...jup, key: "deep-narrow", spreadApr: 0.1 },
      { ...jup, key: "deep-wide", spreadApr: 0.3 },
    ];
    expect(pairsBestFirst(pairs).map((p) => p.key)).toEqual(["deep-wide", "deep-narrow", "thin-wide"]);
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
