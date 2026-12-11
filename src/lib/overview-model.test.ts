import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import { holdDaysFor } from "./earn-view";
import { howItWorksFigures, OVERVIEW_HOLD_DAYS, overviewReturn, summarizeCategories, toMarkets } from "./overview-model";
import type { IntervalTicker } from "./funding-intervals";
import { venueById } from "./venues";

// Test inputs only: shaped like CoinGecko responses, values chosen to make the
// arithmetic easy to check by hand.
const DEEP = { openInterestUsd: 5_000_000, volume24hUsd: 5_000_000 };
const THIN = { openInterestUsd: 1_000, volume24hUsd: 1_000 };

function ticker(venueId: string, symbol: string, ids: { coinId?: string; rwaId?: string }, pctPerHour: number, extra: Partial<IntervalTicker> = {}): IntervalTicker {
  return {
    venueId,
    symbol,
    indexId: symbol,
    coinId: ids.coinId ?? null,
    rwaId: ids.rwaId ?? null,
    fundingRatePercent: pctPerHour,
    spreadPercent: null,
    priceUsd: null,
    fundingIntervalHours: 1,
    takerFeeBps: venueById(venueId)?.takerFeeBps ?? 0,
    ...DEEP,
    ...extra,
  };
}

const coins: Record<string, AssetInfo> = {
  jup: { symbol: "JUP", name: "Jupiter", image: "https://img/jup.png" },
  bonk: { symbol: "BONK", name: "Bonk", image: "https://img/bonk.png" },
  wif: { symbol: "WIF", name: "dogwifhat", image: "https://img/wif.png" },
  sol: { symbol: "SOL", name: "Solana", image: "https://img/sol.png" },
  "pax-gold": { symbol: "PAXG", name: "PAX Gold", image: "https://img/paxg.png" },
};
const rwas: Record<string, RwaInfo> = {
  nvidia: { symbol: "NVDA", name: "Nvidia", image: "https://img/nvda.png", assetType: "stock" },
  gold: { symbol: "XAU", name: "Gold", image: "https://img/xau.png", assetType: "commodity" },
};

// 0.006 %/h = 52.56% APR; 0.004 %/h = 35.04%; 0.001 %/h = 8.76%.
const tickers: IntervalTicker[] = [
  ticker("phoenix", "JUP", { coinId: "jup" }, 0.006),
  ticker("backpack-futures", "JUP_USDC_PERP", { coinId: "jup" }, 0.004, { spreadPercent: 0.05 }),
  ticker("bulk", "JUP-USD", { coinId: "jup" }, 0.001),
  ticker("bulk", "BONK-USD", { coinId: "bonk" }, 0.02),
  ticker("backpack-futures", "BONK_USDC_PERP", { coinId: "bonk" }, 0.003),
  ticker("phoenix", "WIF", { coinId: "wif" }, 0.05, THIN),
  ticker("phoenix", "SOL", { coinId: "sol" }, -0.002),
  ticker("phoenix", "NVDA", { rwaId: "nvidia" }, 0.002),
  ticker("backpack-futures", "XAU_USDC_PERP", { rwaId: "gold" }, 0.003),
  ticker("backpack-futures", "PAXG_USDC_PERP", { coinId: "pax-gold", rwaId: "gold" }, 0.001),
  ticker("phoenix", "UNKNOWN", { coinId: "not-in-coingecko" }, 0.9),
  ticker("binance_futures", "JUPUSDT", { coinId: "jup" }, 0.9),
];

const markets = toMarkets(tickers, coins, rwas);
const find = (venueId: string, symbol: string) => markets.find((m) => m.venue.id === venueId && m.symbol === symbol)!;

describe("toMarkets", () => {
  it("annualises CoinGecko's percent-per-hour funding", () => {
    expect(find("phoenix", "JUP").apr).toBeCloseTo(0.5256, 12);
    expect(find("phoenix", "SOL").apr).toBeCloseTo(-0.1752, 12);
  });

  it("spreads a rate quoted per 8-hour interval over its 8 hours", () => {
    // 0.008% per 8h = 0.001%/h = 8.76% APR
    const [gold] = toMarkets([ticker("phoenix", "GOLD", { rwaId: "gold" }, 0.008, { fundingIntervalHours: 8 })], coins, rwas);
    expect(gold.hourlyRate).toBeCloseTo(0.00001, 15);
    expect(gold.apr).toBeCloseTo(0.0876, 12);
  });

  it("drops tickers on other venues or without CoinGecko asset data", () => {
    expect(markets.some((m) => m.symbol === "UNKNOWN" || m.symbol === "JUPUSDT")).toBe(false);
  });

  it("treats a ticker with an RWA id as a real-world asset", () => {
    expect(find("backpack-futures", "PAXG_USDC_PERP").asset.key).toBe("rwa:gold");
  });

  it("marks thin markets as not eligible", () => {
    expect(find("phoenix", "WIF").eligible).toBe(false);
    expect(find("phoenix", "JUP").eligible).toBe(true);
  });
});

describe("summarizeCategories", () => {
  const summaries = summarizeCategories(markets, [
    { name: "Meme", coinIds: ["bonk", "wif"] },
    { name: "DeFi", coinIds: ["jup"] },
    { name: "Gaming", coinIds: ["nothing"] },
    { name: "TradFi", realWorldAssets: true },
  ]);

  it("averages each coin's best eligible rate and sorts categories highest first", () => {
    expect(summaries.map((s) => s.name)).toEqual(["Meme", "DeFi", "TradFi", "Gaming"]);
    // BONK's best is BULK (175.2%); WIF is too thin to count.
    expect(summaries[0].averageApr).toBeCloseTo(1.752, 12);
    expect(summaries[0].top.map((m) => m.venue.id)).toEqual(["bulk"]);
    // NVDA 17.52% and gold's best venue 26.28%.
    expect(summaries[2].averageApr).toBeCloseTo((0.1752 + 0.2628) / 2, 12);
  });

  it("has no average for a category without coins", () => {
    expect(summaries[3]).toMatchObject({ averageApr: null, top: [] });
  });
});

describe("howItWorksFigures", () => {
  const jup = find("phoenix", "JUP");
  const row = { asset: jup.asset, venue: { id: "phoenix" as const, name: "Phoenix" }, apr: jup.apr, hourlyRate: jup.hourlyRate, feesBps: 25.5 };

  it("fills the steps from Earn's best hedge on $1,000", () => {
    const figures = howItWorksFigures(row, markets);
    expect(figures.rates.map((r) => r.venue.id)).toEqual(["phoenix", "backpack-futures", "bulk"]);
    expect(figures.rates[1].share).toBeCloseTo(0.004 / 0.006, 12);
    // Spot and short of $1,000 each plus $1,000 of USDC margin.
    expect(figures.hedge).toMatchObject({ spotUsd: 1000, perpUsd: 1000, marginUsd: 1000, capitalUsd: 2000, exposureUsd: 0 });
    expect(figures.hedge.feesUsd).toBeCloseTo(2.55, 9);
    // The 7-day Standard hold at 0.006%/h: $1.44 a day, charted in 7 even steps.
    expect(figures.hold.days).toBe(7);
    expect(figures.hold.cumulativeUsd).toHaveLength(7);
    expect(figures.hold.cumulativeUsd[0]).toBeCloseTo(1.44, 9);
    expect(figures.hold.cumulativeUsd[6]).toBeCloseTo(10.08, 9);
    expect(figures.hold.earnedUsd).toBeCloseTo(10.08, 9);
    expect(figures.hold.netUsd).toBeCloseTo(10.08 - 2.55, 9);
    // ($10.08 − $2.55) ÷ $2,000 × 365 ÷ 7
    expect(figures.hold.returnOnCapital).toBeCloseTo(((10.08 - 2.55) / 2000) * (365 / 7), 9);
  });

  it("still shows the hedge's Phoenix rate when no market data matches the coin", () => {
    const figures = howItWorksFigures(row, []);
    expect(figures.rates).toEqual([{ venue: row.venue, apr: jup.apr, share: 1 }]);
  });
});

describe("overviewReturn", () => {
  it("is Earn's return at the 7-day Standard hold and 1×, matching How it works", () => {
    expect(OVERVIEW_HOLD_DAYS).toBe(holdDaysFor("standard"));
    const jup = find("phoenix", "JUP");
    const row = { hourlyRate: jup.hourlyRate, feesBps: 25.5, stakingYield: null, capitalPerDollar: 2, marginOption: null };
    const figures = howItWorksFigures({ asset: jup.asset, venue: { id: "phoenix", name: "Phoenix" }, apr: jup.apr, hourlyRate: jup.hourlyRate, feesBps: 25.5 }, markets);
    expect(overviewReturn(row).returnOnCapital).toBeCloseTo(figures.hold.returnOnCapital!, 12);
  });
});
