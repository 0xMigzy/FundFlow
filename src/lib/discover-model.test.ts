import { describe, expect, it } from "vitest";
import type { AssetInfo, PerpTicker, RwaInfo } from "./coingecko";
import {
  bestPerpPerp,
  bestTradfi,
  biggestMoves,
  howItWorksFigures,
  summarizeCategories,
  summarizeVenues,
  toMarkets,
  toSpotPerpPick,
} from "./discover-model";
import { snapshotKey } from "./snapshot-store";

// Test inputs only: shaped like CoinGecko responses, values chosen to make the
// arithmetic easy to check by hand.
const DEEP = { openInterestUsd: 5_000_000, volume24hUsd: 5_000_000 };
const THIN = { openInterestUsd: 1_000, volume24hUsd: 1_000 };

function ticker(venueId: string, symbol: string, ids: { coinId?: string; rwaId?: string }, pctPerHour: number, extra: Partial<PerpTicker> = {}): PerpTicker {
  return {
    venueId,
    symbol,
    indexId: symbol,
    coinId: ids.coinId ?? null,
    rwaId: ids.rwaId ?? null,
    fundingRatePercent: pctPerHour,
    spreadPercent: null,
    priceUsd: null,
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
const tickers: PerpTicker[] = [
  ticker("phoenix", "JUP", { coinId: "jup" }, 0.006),
  ticker("pacifica", "JUP-PERP_USDC", { coinId: "jup" }, 0.004, { spreadPercent: 0.05 }),
  ticker("bulk", "JUP-USD", { coinId: "jup" }, 0.001),
  ticker("gmx-perpetuals-v2-solana", "BONK/USD", { coinId: "bonk" }, 0.02),
  ticker("pacifica", "BONK-PERP_USDC", { coinId: "bonk" }, 0.003),
  ticker("phoenix", "WIF", { coinId: "wif" }, 0.05, THIN),
  ticker("phoenix", "SOL", { coinId: "sol" }, -0.002),
  ticker("phoenix", "NVDA", { rwaId: "nvidia" }, 0.002),
  ticker("pacifica", "XAU-PERP_USDC", { rwaId: "gold" }, 0.003),
  ticker("pacifica", "PAXG-PERP_USDC", { coinId: "pax-gold", rwaId: "gold" }, 0.001),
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

  it("drops tickers on other venues or without CoinGecko asset data", () => {
    expect(markets.some((m) => m.symbol === "UNKNOWN" || m.symbol === "JUPUSDT")).toBe(false);
  });

  it("treats a ticker with an RWA id as a real-world asset", () => {
    expect(find("pacifica", "PAXG-PERP_USDC").asset.key).toBe("rwa:gold");
  });

  it("marks thin markets as not eligible", () => {
    expect(find("phoenix", "WIF").eligible).toBe(false);
    expect(find("phoenix", "JUP").eligible).toBe(true);
  });
});

describe("summarizeVenues", () => {
  it("lists the Solana venues with CoinGecko logos and whether they have markets", () => {
    const venues = summarizeVenues(markets.filter((m) => m.venue.id !== "bulk"), { phoenix: "https://img/phx.png" });
    expect(venues.map((v) => v.name)).toEqual(["Phoenix", "Pacifica", "GMTrade", "BULK"]);
    expect(venues[0]).toMatchObject({ logo: "https://img/phx.png", live: true });
    expect(venues[1].logo).toBeNull();
    expect(venues[3].live).toBe(false);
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

describe("bestPerpPerp", () => {
  it("shorts the highest rate and longs the lowest on another venue", () => {
    const pick = bestPerpPerp(markets)!;
    expect(pick.asset.symbol).toBe("JUP");
    expect(pick.short.venue.id).toBe("phoenix");
    expect(pick.long.venue.id).toBe("bulk");
    expect(pick.spreadApr).toBeCloseTo(0.5256 - 0.0876, 12);
    expect(pick.dailyUsd).toBeCloseTo((10_000 * (0.5256 - 0.0876)) / 365, 9);
  });

  it("ignores venues with an unreported borrow fee", () => {
    // BONK pays most on GMTrade, but only Pacifica is left, so there is no pair.
    expect(bestPerpPerp(markets.filter((m) => m.asset.symbol === "BONK"))).toBeNull();
  });
});

describe("bestTradfi", () => {
  it("picks the highest-paying real-world asset", () => {
    expect(bestTradfi(markets, new Date("2026-12-08T15:00:00Z"))!.market.symbol).toBe("XAU-PERP_USDC");
  });

  it("says whether the US market is closed for stocks only", () => {
    const stocks = markets.filter((m) => m.asset.id === "nvidia");
    expect(bestTradfi(stocks, new Date("2026-12-12T15:00:00Z"))!.marketClosed).toBe(true); // Saturday
    expect(bestTradfi(stocks, new Date("2026-12-08T15:00:00Z"))!.marketClosed).toBe(false);
    expect(bestTradfi(markets, new Date("2026-12-12T15:00:00Z"))!.marketClosed).toBeNull(); // gold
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
    // BONK's best is GMTrade (175.2%); WIF is too thin to count.
    expect(summaries[0].averageApr).toBeCloseTo(1.752, 12);
    expect(summaries[0].top.map((m) => m.venue.id)).toEqual(["gmx-perpetuals-v2-solana"]);
    // NVDA 17.52% and gold's best venue 26.28%.
    expect(summaries[2].averageApr).toBeCloseTo((0.1752 + 0.2628) / 2, 12);
  });

  it("has no average for a category without coins", () => {
    expect(summaries[3]).toMatchObject({ averageApr: null, top: [] });
  });
});

describe("biggestMoves", () => {
  it("ranks changes in points, flags flips and skips markets without history", () => {
    const moves = biggestMoves(
      markets,
      {
        [snapshotKey("phoenix", "JUP")]: 0.002, // 17.52% → 52.56%: up 35 points
        [snapshotKey("phoenix", "SOL")]: 0.001, // 8.76% → −17.52%: flipped
        [snapshotKey("pacifica", "BONK-PERP_USDC")]: 0.003, // unchanged
      },
      3
    );
    expect(moves.map((m) => m.market.asset.symbol)).toEqual(["JUP", "SOL"]);
    expect(moves[0].changePoints).toBeCloseTo(35.04, 9);
    expect(moves[0].flipped).toBe(false);
    expect(moves[1].flipped).toBe(true);
  });
});

describe("howItWorksFigures", () => {
  it("fills the steps from the top hedge", () => {
    const pick = toSpotPerpPick(find("phoenix", "JUP"), 25.5);
    const figures = howItWorksFigures(pick, markets);
    expect(figures.rates.map((r) => r.venue.id)).toEqual(["phoenix", "pacifica", "bulk"]);
    expect(figures.rates[1].share).toBeCloseTo(0.004 / 0.006, 12);
    expect(figures.hedge.exposureUsd).toBe(0);
    expect(figures.week.cumulativeUsd).toHaveLength(7);
    expect(figures.week.cumulativeUsd[0]).toBeCloseTo(1.44, 9);
    expect(figures.week.earnedUsd).toBeCloseTo(10.08, 9);
    expect(figures.week.netUsd).toBeCloseTo(10.08 - 2.55, 9);
  });
});
