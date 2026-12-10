import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import {
  biggestMoves,
  earnHeroRow,
  howItWorksFigures,
  summarizeCategories,
  summarizeVenues,
  toMarkets,
  toSpotPerpPick,
} from "./discover-model";
import type { IntervalTicker } from "./funding-intervals";
import { snapshotKey } from "./snapshot-store";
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

describe("summarizeVenues", () => {
  it("lists the three Solana venues with CoinGecko logos and whether they have markets", () => {
    const venues = summarizeVenues(markets.filter((m) => m.venue.id !== "bulk"), { phoenix: "https://img/phx.png" });
    expect(venues.map((v) => v.name)).toEqual(["Phoenix", "BULK", "Backpack"]);
    expect(venues[0]).toMatchObject({ logo: "https://img/phx.png", live: true });
    expect(venues[1]).toMatchObject({ logo: null, live: false });
    expect(venues[2].live).toBe(true);
  });
});

describe("toSpotPerpPick", () => {
  it("prices a $1,000 hedge from its fees in bps (design: $1.44 a day, 30.1% net APR at 43 bps)", () => {
    const pick = toSpotPerpPick(find("phoenix", "JUP"), 43);
    expect(pick.feesUsd).toBeCloseTo(4.3, 9);
    expect(pick.dailyUsd).toBeCloseTo(1.44, 9);
    expect(pick.breakEvenDays).toBeCloseTo(4.3 / 1.44, 9);
    expect(pick.netApr).toBeCloseTo(0.3014, 4);
    // Over the $2,000 tied up: ($10.08 − $4.30) ÷ $2,000 × 365 ÷ 7.
    expect(pick.returnOnCapital).toBeCloseTo(((10.08 - 4.3) / 2000) * (365 / 7), 9);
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

describe("biggestMoves", () => {
  it("ranks changes in points, flags flips, keeps each comparison's age and source, and skips markets without one", () => {
    const moves = biggestMoves(
      markets,
      {
        // Hourly rates (fractions) about a day ago.
        [snapshotKey("phoenix", "JUP")]: { hourlyRate: 0.00002, hoursAgo: 24, source: "venue" }, // 17.52% → 52.56%: up 35 points
        [snapshotKey("phoenix", "SOL")]: { hourlyRate: 0.00001, hoursAgo: 21, source: "snapshot" }, // 8.76% → −17.52%: flipped
        [snapshotKey("backpack-futures", "BONK_USDC_PERP")]: { hourlyRate: 0.00003, hoursAgo: 24, source: "venue" }, // unchanged
      },
      3
    );
    expect(moves.map((m) => m.market.asset.symbol)).toEqual(["JUP", "SOL"]);
    expect(moves[0].changePoints).toBeCloseTo(35.04, 9);
    expect(moves[0]).toMatchObject({ flipped: false, hoursAgo: 24, source: "venue" });
    expect(moves[1]).toMatchObject({ flipped: true, hoursAgo: 21, source: "snapshot" });
  });
});

describe("howItWorksFigures", () => {
  it("fills the steps from the top hedge", () => {
    const pick = toSpotPerpPick(find("phoenix", "JUP"), 25.5);
    const figures = howItWorksFigures(pick, markets);
    expect(figures.rates.map((r) => r.venue.id)).toEqual(["phoenix", "backpack-futures", "bulk"]);
    expect(figures.rates[1].share).toBeCloseTo(0.004 / 0.006, 12);
    expect(figures.hedge.exposureUsd).toBe(0);
    expect(figures.week.cumulativeUsd).toHaveLength(7);
    expect(figures.week.cumulativeUsd[0]).toBeCloseTo(1.44, 9);
    expect(figures.week.earnedUsd).toBeCloseTo(10.08, 9);
    expect(figures.week.netUsd).toBeCloseTo(10.08 - 2.55, 9);
  });
});

describe("earnHeroRow", () => {
  const row = (margin: string, kind: "standard" | "staked" | "efficient", returnOnCapital: number | null, buildable: boolean) => ({
    margin,
    kind,
    returnOnCapital,
    marginOption: kind === "standard" ? null : { buildable },
  });

  it("picks the buildable staked hedge with the best return on capital, over a better one that can't be built yet", () => {
    const rows = [row("hSOL", "staked", 0.12, false), row("JitoSOL", "staked", 0.08, true), row("SOL", "efficient", 0.2, true), row("USDC", "standard", 0.3, false)];
    expect(earnHeroRow(rows)?.margin).toBe("JitoSOL");
  });

  it("picks between buildable ones by return on capital", () => {
    expect(earnHeroRow([row("JitoSOL", "staked", 0.08, true), row("hSOL", "staked", 0.09, true)])?.margin).toBe("hSOL");
  });

  it("falls back to the best return on capital when none can be built", () => {
    expect(earnHeroRow([row("JitoSOL", "staked", 0.08, false), row("hSOL", "staked", 0.09, false)])?.margin).toBe("hSOL");
  });

  it("skips staked hedges that don't pay after fees or have no figure", () => {
    expect(earnHeroRow([row("JitoSOL", "staked", -0.01, true), row("hSOL", "staked", null, true)])).toBeNull();
    expect(earnHeroRow([row("JitoSOL", "staked", -0.01, true), row("hSOL", "staked", 0.02, false)])?.margin).toBe("hSOL");
  });

  it("is null without staked rows", () => {
    expect(earnHeroRow([row("SOL", "efficient", 0.2, true)])).toBeNull();
  });
});
