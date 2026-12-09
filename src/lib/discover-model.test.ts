import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import {
  biggestMoves,
  howItWorksFigures,
  summarizeCategories,
  toMarkets,
  toSpotPerpPick,
} from "./discover-model";
import type { IntervalTicker } from "./funding-intervals";
import { snapshotKey } from "./snapshot-store";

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
    takerFeeBps: null,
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
  ticker("phoenix", "BONK", { coinId: "bonk" }, 0.02),
  ticker("phoenix", "WIF", { coinId: "wif" }, 0.05, THIN),
  ticker("phoenix", "SOL", { coinId: "sol" }, -0.002),
  ticker("phoenix", "NVDA", { rwaId: "nvidia" }, 0.002),
  ticker("phoenix", "XAU", { rwaId: "gold" }, 0.003),
  ticker("phoenix", "PAXG", { coinId: "pax-gold", rwaId: "gold" }, 0.001, { takerFeeBps: 0.35 }),
  ticker("phoenix", "UNKNOWN", { coinId: "not-in-coingecko" }, 0.9),
  ticker("pacifica", "JUP-PERP_USDC", { coinId: "jup" }, 0.9),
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

  it("keeps only Phoenix markets with CoinGecko asset data", () => {
    expect(markets.every((m) => m.venue.id === "phoenix")).toBe(true);
    expect(markets.some((m) => m.symbol === "UNKNOWN")).toBe(false);
  });

  it("uses a market's own taker fee where Phoenix lists one, else Phoenix's base fee", () => {
    expect(find("phoenix", "PAXG").venue.takerFeeBps).toBe(0.35);
    expect(find("phoenix", "JUP").venue.takerFeeBps).toBe(3.5);
  });

  it("treats a ticker with an RWA id as a real-world asset", () => {
    expect(find("phoenix", "PAXG").asset.key).toBe("rwa:gold");
  });

  it("marks thin markets as not eligible", () => {
    expect(find("phoenix", "WIF").eligible).toBe(false);
    expect(find("phoenix", "JUP").eligible).toBe(true);
  });
});

describe("toSpotPerpPick", () => {
  it("prices a $1,000 hedge from its fees in bps (design: $1.44 a day, 30.1% net APR at 43 bps)", () => {
    const pick = toSpotPerpPick(find("phoenix", "JUP"), 43);
    expect(pick.feesUsd).toBeCloseTo(4.3, 9);
    expect(pick.dailyUsd).toBeCloseTo(1.44, 9);
    expect(pick.breakEvenDays).toBeCloseTo(4.3 / 1.44, 9);
    expect(pick.netApr).toBeCloseTo(0.3014, 4);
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
    // BONK 175.2%; WIF is too thin to count.
    expect(summaries[0].averageApr).toBeCloseTo(1.752, 12);
    expect(summaries[0].top.map((m) => m.symbol)).toEqual(["BONK"]);
    // NVDA 17.52% and gold's best market (XAU) 26.28%.
    expect(summaries[2].averageApr).toBeCloseTo((0.1752 + 0.2628) / 2, 12);
    expect(summaries[2].top.map((m) => m.symbol)).toEqual(["XAU", "NVDA"]);
  });

  it("has no average for a category without coins", () => {
    expect(summaries[3]).toMatchObject({ averageApr: null, top: [] });
  });
});

describe("biggestMoves", () => {
  it("ranks changes in points, flags flips, skips markets without history and attaches the market median", () => {
    const jupMedian = { medianApr: 0.2, venues: 5 };
    const moves = biggestMoves(
      markets,
      {
        // Hourly rates (fractions) from the snapshot a day ago.
        [snapshotKey("phoenix", "JUP")]: 0.00002, // 17.52% → 52.56%: up 35 points
        [snapshotKey("phoenix", "SOL")]: 0.00001, // 8.76% → −17.52%: flipped
        [snapshotKey("phoenix", "BONK")]: 0.0002, // unchanged
      },
      3,
      { "coin:jup": jupMedian }
    );
    expect(moves.map((m) => m.market.asset.symbol)).toEqual(["JUP", "SOL"]);
    expect(moves[0].changePoints).toBeCloseTo(35.04, 9);
    expect(moves[0].flipped).toBe(false);
    expect(moves[0].benchmark).toBe(jupMedian);
    expect(moves[1].flipped).toBe(true);
    expect(moves[1].benchmark).toBeNull();
  });
});

describe("howItWorksFigures", () => {
  it("compares Phoenix with the market median and fills the steps from the top hedge", () => {
    const pick = toSpotPerpPick(find("phoenix", "JUP"), 25.5);
    const figures = howItWorksFigures(pick, { medianApr: 0.3504, venues: 7 });
    expect(figures.rates.map((r) => [r.name, r.venueId])).toEqual([
      ["Phoenix", "phoenix"],
      ["Market median", null],
    ]);
    expect(figures.rates[0].share).toBe(1);
    expect(figures.rates[1].share).toBeCloseTo(0.3504 / 0.5256, 12);
    expect(figures.hedge.exposureUsd).toBe(0);
    expect(figures.week.cumulativeUsd).toHaveLength(7);
    expect(figures.week.cumulativeUsd[0]).toBeCloseTo(1.44, 9);
    expect(figures.week.earnedUsd).toBeCloseTo(10.08, 9);
    expect(figures.week.netUsd).toBeCloseTo(10.08 - 2.55, 9);
  });

  it("shows Phoenix alone without a market median", () => {
    const figures = howItWorksFigures(toSpotPerpPick(find("phoenix", "JUP"), 25.5), null);
    expect(figures.rates.map((r) => r.name)).toEqual(["Phoenix"]);
  });
});
