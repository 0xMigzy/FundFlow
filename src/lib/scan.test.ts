import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import type { IntervalTicker } from "./funding-intervals";
import { toMarkets } from "./overview-model";
import { buildScanRows, filterScanRows, NO_QUOTE_NOTE, scanKind, sortScanRows, type ScanFilters } from "./scan";
import { buildSpotRows } from "./scanner-model";
import type { SpotQuote } from "./spot-quotes";
import { historyKey, venueById } from "./venues";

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
  gold: { symbol: "XAU", name: "Gold", image: "https://img/gold.png", assetType: "commodity" },
};
// 0.006 %/h = 52.56% APR; 0.004 = 35.04%; 0.003 = 26.28%; 0.002 = 17.52%; −0.001 = −8.76%.
const markets = toMarkets(
  [
    ticker("phoenix", "JUP", { coinId: "jup" }, 0.006, { priceUsd: 0.2002 }),
    ticker("backpack-futures", "JUP_USDC_PERP", { coinId: "jup" }, 0.009),
    ticker("phoenix", "SOL", { coinId: "sol" }, 0.004),
    ticker("phoenix", "BONK", { coinId: "bonk" }, 0.003),
    ticker("phoenix", "NVDA", { rwaId: "nvidia" }, 0.002, { openInterestUsd: 50_000 }),
    ticker("phoenix", "GOLD", { rwaId: "gold" }, -0.001),
  ],
  coins,
  rwas
);

const TUESDAY_NOON_ET = new Date("2026-12-08T17:00:00Z");
const SATURDAY = new Date("2026-12-12T17:00:00Z");
const NOW_S = TUESDAY_NOON_ET.getTime() / 1000;
// BONK and GOLD have no Solana token on CoinGecko.
const MINTS = { "coin:jup": "JUPmint", "coin:sol": "SOLmint", "rwa:nvidia": "NVDAxmint" };
const quote = (mint: string, costBps: number, spotPriceUsd: number, perpPriceUsd: number): SpotQuote => ({
  costBps,
  quotedAt: NOW_S - 600,
  mint,
  spotPriceUsd,
  perpPriceUsd,
  verified: true,
});
const QUOTES: Record<string, SpotQuote> = {
  "coin:jup": quote("JUPmint", 18.5, 0.2005, 0.2002),
  "rwa:nvidia": quote("NVDAxmint", 10, 129, 128.5),
};
const steadyWeek = Array.from({ length: 168 }, () => 0.00004);
const WEEKS = {
  [historyKey("phoenix", "JUP")]: steadyWeek,
  [historyKey("phoenix", "SOL")]: steadyWeek,
  [historyKey("phoenix", "NVDA")]: steadyWeek,
};
const earnRows = buildSpotRows({ markets, weeks: WEEKS, quotes: QUOTES, spotMints: MINTS, now: TUESDAY_NOON_ET });
const input = {
  markets,
  spotMints: MINTS,
  earnRows,
  // SOL's median is close to its own rate: market-wide.
  medians: { "coin:sol": { medianApr: 0.3, venues: 5 } },
  // BONK's figure has no spot token to belong to.
  liquidity: { "coin:jup": 4_000_000, "coin:sol": 1_000_000, "coin:bonk": 9_000_000 },
  weeks: WEEKS,
  quotes: QUOTES,
  now: TUESDAY_NOON_ET,
};
const rows = buildScanRows(input);
const row = (symbol: string, list = rows) => list.find((r) => r.symbol === symbol)!;

describe("buildScanRows", () => {
  it("lists every Phoenix market once, hedgeable or not, highest funding first", () => {
    expect(rows.map((r) => r.symbol)).toEqual(["JUP", "SOL", "BONK", "NVDA", "GOLD"]);
    expect(row("SOL").apr).toBeCloseTo(0.3504, 9);
    expect(row("GOLD").apr).toBeCloseTo(-0.0876, 9);
  });

  it("marks exactly Earn's rows hedgeable", () => {
    expect(earnRows.map((r) => r.symbol)).toEqual(["JUP", "NVDA"]);
    expect(rows.filter((r) => r.hedgeable).map((r) => r.symbol)).toEqual(["JUP", "NVDA"]);
  });

  it("says whether CoinGecko maps a Jupiter spot token, and shows exit liquidity only for one", () => {
    expect(rows.map((r) => [r.symbol, r.spotAvailable, r.exitLiquidityUsd])).toEqual([
      ["JUP", true, 4_000_000],
      ["SOL", true, 1_000_000],
      ["BONK", false, null],
      ["NVDA", true, null],
      ["GOLD", false, null],
    ]);
  });

  it("sorts each market into crypto, stocks or commodities", () => {
    expect(rows.map((r) => r.kind)).toEqual(["crypto", "crypto", "crypto", "stocks", "commodities"]);
    expect(scanKind({ kind: "rwa", assetType: "etf" })).toBe("stocks");
  });

  it("keeps Earn's grade for a hedgeable market", () => {
    const jup = earnRows.find((r) => r.symbol === "JUP")!;
    expect(row("JUP")).toMatchObject({ grade: jup.grade, status: jup.status, summary: jup.summary, note: null });
  });

  it("grades the other markets from their history, depth and the market median", () => {
    // 7 bps of Phoenix fees against $0.96 a day on $1,000 pays back in under a day; market-wide funding.
    expect(row("SOL")).toMatchObject({ grade: "A", status: "graded", note: NO_QUOTE_NOTE });
    expect(row("SOL").lasting).toEqual({ verdict: "marketWide", medianApr: 0.3, venues: 5 });
    // Paying over twice the median fails the will-it-last check.
    const phoenixOnly = buildScanRows({ ...input, medians: { "coin:sol": { medianApr: 0.1, venues: 4 } } });
    expect(row("SOL", phoenixOnly).lasting?.verdict).toBe("phoenixOnly");
    expect(row("SOL", phoenixOnly).grade).toBe("B");
  });

  it("shows 'Building history' while a market has under 7 days of history", () => {
    expect(row("BONK")).toMatchObject({ grade: null, status: "building" });
  });

  it("leaves the median and the will-it-last tag empty without a market median", () => {
    expect(row("BONK")).toMatchObject({ median: null, lasting: null });
  });

  it("fails break-even on a market that charges shorts, without the no-quote note", () => {
    const gold = buildScanRows({ ...input, weeks: { ...WEEKS, [historyKey("phoenix", "GOLD")]: steadyWeek } });
    expect(row("GOLD", gold).failed.map((f) => f.check)).toContain("breakEven");
    expect(row("GOLD", gold).note).toBeNull();
  });

  it("counts a Jupiter quote only when it was made for the token CoinGecko lists", () => {
    const stale = buildScanRows({ ...input, quotes: { ...QUOTES, "coin:sol": quote("OLDmint", 10, 60, 60) } });
    expect(row("SOL", stale).note).toBe(NO_QUOTE_NOTE);
    const fresh = buildScanRows({ ...input, quotes: { ...QUOTES, "coin:sol": quote("SOLmint", 10, 60, 60) } });
    expect(row("SOL", fresh).note).toBeNull();
  });

  it("flags thin books, closed US stock markets (not commodities) and flipped funding", () => {
    expect(row("NVDA").flags).toEqual(["thinBook"]);
    const weekend = buildScanRows({ ...input, now: SATURDAY, dayAgoRates: { "phoenix|SOL": -0.00001 } });
    expect(row("NVDA", weekend).flags).toEqual(["thinBook", "marketClosed"]);
    expect(row("GOLD", weekend).flags).toEqual([]);
    expect(row("SOL", weekend).flags).toEqual(["fundingFlipped"]);
  });
});

describe("filterScanRows", () => {
  const all: ScanFilters = { query: "", kind: "all", hedgeableOnly: false };
  const symbols = (f: Partial<ScanFilters>) => filterScanRows(rows, { ...all, ...f }).map((r) => r.symbol);

  it("keeps every row without filters", () => {
    expect(symbols({})).toEqual(["JUP", "SOL", "BONK", "NVDA", "GOLD"]);
  });

  it("searches the symbol, the name and the Phoenix market, ignoring case and spaces", () => {
    expect(symbols({ query: " nvid " })).toEqual(["NVDA"]);
    expect(symbols({ query: "xau" })).toEqual(["GOLD"]);
    expect(symbols({ query: "gold" })).toEqual(["GOLD"]);
  });

  it("filters by market type", () => {
    expect(symbols({ kind: "crypto" })).toEqual(["JUP", "SOL", "BONK"]);
    expect(symbols({ kind: "stocks" })).toEqual(["NVDA"]);
    expect(symbols({ kind: "commodities" })).toEqual(["GOLD"]);
  });

  it("keeps only Earn's markets when 'Hedgeable only' is on, combined with the other filters", () => {
    expect(symbols({ hedgeableOnly: true })).toEqual(["JUP", "NVDA"]);
    expect(symbols({ hedgeableOnly: true, kind: "crypto" })).toEqual(["JUP"]);
  });
});

describe("sortScanRows", () => {
  it("sorts by funding APR either way without changing the input", () => {
    expect(sortScanRows(rows, "asc").map((r) => r.symbol)).toEqual(["GOLD", "NVDA", "BONK", "SOL", "JUP"]);
    expect(rows.map((r) => r.symbol)).toEqual(["JUP", "SOL", "BONK", "NVDA", "GOLD"]);
  });

  it("breaks ties by open interest, deepest first", () => {
    const tied = [
      { key: "a", apr: 0.1, openInterestUsd: 1 },
      { key: "b", apr: 0.1, openInterestUsd: 3 },
    ];
    expect(sortScanRows(tied, "desc").map((r) => r.key)).toEqual(["b", "a"]);
    expect(sortScanRows(tied, "asc").map((r) => r.key)).toEqual(["b", "a"]);
  });
});
