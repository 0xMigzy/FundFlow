import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import {
  bestHedge,
  homeTable,
  HOME_TABLE_ROWS,
  marketsTracked,
  overviewReturn,
  perThousandFigures,
  toMarkets,
  withReturns,
} from "./overview-model";
import type { Grade } from "./grades";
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

// A hedge per $1 (USDC margin: $2 of capital per $1 hedged), at
// `pctPerHour` funding and 25.5 bps of fees.
function hedge(key: string, grade: Grade | null, pctPerHour: number) {
  return {
    key,
    grade,
    hourlyRate: pctPerHour / 100,
    feesBps: 25.5,
    stakingYield: null,
    capitalPerDollar: 2,
    breakEvenDays: null,
  };
}

describe("overviewReturn", () => {
  it("is Earn's return over the 7-day example hold at 1×", () => {
    // Per $1 at 0.006%/h: $0.01008 of funding over 7 days, $0.00255 of fees, on $2 of capital.
    expect(overviewReturn(hedge("jup", "A", 0.006)).returnOnCapital).toBeCloseTo(((0.01008 - 0.00255) / 2) * (365 / 7), 12);
  });
});

describe("withReturns", () => {
  it("keeps every row with its net return, negative ones too, best first", () => {
    const rows = [hedge("low", "A", 0.002), hedge("fees-win", "A", 0.001), hedge("flipped", "A", -0.002), hedge("high", "B", 0.006)];
    // 0.001%/h earns $0.00168 per $1 in 7 days, under the $0.00255 of fees: listed, with its negative return.
    const ranked = withReturns(rows);
    expect(ranked.map((p) => p.row.key)).toEqual(["high", "low", "fees-win", "flipped"]);
    expect(ranked[0].returnOnCapital).toBe(overviewReturn(rows[3]).returnOnCapital);
    expect(ranked[2].returnOnCapital).toBeLessThan(0);
  });
});

describe("bestHedge", () => {
  it("leads with the best hedge graded A or B, over riskier ones that pay more", () => {
    const rows = withReturns([hedge("c", "C", 0.02), hedge("new", null, 0.01), hedge("b", "B", 0.004), hedge("a", "A", 0.003)]);
    expect(bestHedge(rows)).toMatchObject({ row: { key: "b" }, unproven: false });
  });

  it("only leads with a hedge whose return is positive", () => {
    const rows = withReturns([hedge("a-loses", "A", 0.001), hedge("new", null, 0.004)]);
    expect(bestHedge(rows)).toMatchObject({ row: { key: "new" }, unproven: true });
  });

  it("falls back to the best ungraded hedge, flagged unproven", () => {
    const rows = withReturns([hedge("c", "C", 0.02), hedge("new", null, 0.004), hedge("newer", null, 0.006)]);
    expect(bestHedge(rows)).toMatchObject({ row: { key: "newer" }, unproven: true });
  });

  it("has none when only grade C pays, or nothing does", () => {
    expect(bestHedge(withReturns([hedge("c", "C", 0.02)]))).toBeNull();
    expect(bestHedge(withReturns([hedge("flipped", "A", -0.002), hedge("fees-win", "B", 0.001)]))).toBeNull();
  });
});

describe("homeTable", () => {
  it("orders by risk grade (A, B, C, then ungraded), then return, negative returns included, up to five rows", () => {
    const rows = withReturns([
      hedge("new", null, 0.03),
      hedge("c", "C", 0.02),
      hedge("b-low", "B", 0.003),
      hedge("a", "A", 0.004),
      hedge("b-high", "B", 0.01),
      hedge("a-low", "A", 0.002),
      hedge("a-loses", "A", 0.001),
    ]);
    expect(HOME_TABLE_ROWS).toBe(5);
    expect(homeTable(rows).map((p) => p.row.key)).toEqual(["a", "a-low", "a-loses", "b-high", "b-low"]);
  });
});

describe("perThousandFigures", () => {
  it("splits $1,000 deposited into the legs and margin and prices a day, the fees and the payback", () => {
    const row = { ...hedge("jup", "A", 0.006), breakEvenDays: 1.77 };
    const roc = overviewReturn(row).returnOnCapital!;
    const f = perThousandFigures(row, roc);
    // $500 bought, $500 shorted, $500 of USDC margin.
    expect(f.legUsd).toBe(500);
    expect(f.marginUsd).toBe(500);
    // $500 × 0.006%/h × 24 h.
    expect(f.dayEarnedUsd).toBeCloseTo(0.72, 12);
    // 25.5 bps of $500.
    expect(f.feesUsd).toBeCloseTo(1.275, 12);
    expect(f.perDayUsd).toBeCloseTo((roc * 1000) / 365, 12);
    expect(f.breakEvenDays).toBe(1.77);
  });
});

describe("marketsTracked", () => {
  it("sums every venue's markets", () => {
    expect(marketsTracked([{ markets: 12 }, { markets: 0 }, { markets: 30 }])).toBe(42);
  });
});
