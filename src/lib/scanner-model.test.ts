import { describe, expect, it } from "vitest";
import type { AssetInfo, PerpTicker, RwaInfo } from "./coingecko";
import { toMarkets } from "./discover-model";
import {
  bestFirst,
  bestSpotRow,
  buildPairs,
  buildSpotRows,
  DATA_DELAYED_AFTER_MS,
  filterRows,
  isDataDelayed,
  pairsBestFirst,
  xstockCoinId,
  type RowFilters,
} from "./scanner-model";
import { historyKey } from "./venues";

// Test inputs shaped like CoinGecko responses; values chosen for hand-checkable sums.
const DEEP = { openInterestUsd: 5_000_000, volume24hUsd: 5_000_000 };
function ticker(venueId: string, symbol: string, ids: { coinId?: string; rwaId?: string }, pctPerHour: number, extra: Partial<PerpTicker> = {}): PerpTicker {
  return {
    venueId,
    symbol,
    indexId: symbol,
    coinId: ids.coinId ?? null,
    rwaId: ids.rwaId ?? null,
    fundingRatePercent: pctPerHour,
    spreadPercent: null,
    priceUsd: 1,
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
    ticker("gmx-perpetuals-v2-solana", "BONK/USD[USDC-USDC]", { coinId: "bonk" }, 0.004),
    ticker("bulk", "SOL-USD", { coinId: "sol" }, -0.002),
    ticker("phoenix", "NVDA", { rwaId: "nvidia" }, 0.002, { openInterestUsd: 50_000 }),
  ],
  coins,
  rwas
);
const steadyWeek = Array.from({ length: 168 }, () => 0.00006);
const WEEKS = { [historyKey("phoenix", "JUP")]: steadyWeek, [historyKey("phoenix", "NVDA")]: steadyWeek };
const QUOTES = { "coin:jup": { costBps: 18.5, quotedAt: 0 }, "rwa:nvidia": { costBps: 10, quotedAt: 0 } };
const TUESDAY_NOON_ET = new Date("2026-12-08T17:00:00Z");
const SATURDAY = new Date("2026-12-12T17:00:00Z");

const rows = buildSpotRows({ markets, weeks: WEEKS, quotes: QUOTES, now: TUESDAY_NOON_ET });
const row = (venueId: string, symbol: string) => rows.find((r) => r.venue.id === venueId && r.symbol === symbol)!;

describe("buildSpotRows", () => {
  it("lists only markets where shorts are paid, best net APR first", () => {
    expect(rows.map((r) => r.symbol)).toEqual(["JUP", "NVDA", "JUP-PERP_USDC", "BONK/USD[USDC-USDC]"]);
  });

  it("prices fees in bps from the venue fee, spread and the stored Jupiter round trip", () => {
    // Phoenix: 7 bps + no reported spread + 18.5 bps spot = 25.5 bps.
    expect(row("phoenix", "JUP").feesBps).toBeCloseTo(25.5, 9);
    // $2.55 of fees ÷ $1.44 a day on $1,000.
    expect(row("phoenix", "JUP").breakEvenDays).toBeCloseTo(2.55 / 1.44, 9);
    expect(row("phoenix", "JUP").netApr).toBeCloseTo(((10.08 - 2.55) / 1000) * (365 / 7), 9);
  });

  it("grades a market with history and a quote", () => {
    expect(row("phoenix", "JUP")).toMatchObject({ grade: "A", status: "graded" });
  });

  it("shows 'building' while a market has under 7 days of history", () => {
    expect(row("pacifica", "JUP-PERP_USDC")).toMatchObject({ grade: null, status: "building" });
  });

  it("leaves fees and grade empty until the asset has a spot quote", () => {
    expect(row("gmx-perpetuals-v2-solana", "BONK/USD[USDC-USDC]")).toMatchObject({
      feesBps: null,
      breakEvenDays: null,
      netApr: null,
      grade: null,
      status: "no-quote",
    });
  });

  it("flags thin books, borrow fees and closed US markets, and fails the flags check for them", () => {
    expect(row("gmx-perpetuals-v2-solana", "BONK/USD[USDC-USDC]").flags).toEqual(["borrowFee"]);
    // $50,000 open interest is under the liquidity check's minimum.
    expect(row("phoenix", "NVDA").flags).toEqual(["thinBook"]);
    const weekend = buildSpotRows({ markets, weeks: WEEKS, quotes: QUOTES, now: SATURDAY });
    const nvda = weekend.find((r) => r.symbol === "NVDA")!;
    expect(nvda.flags).toEqual(["thinBook", "marketClosed"]);
    // Thin book and closed market: two failed checks.
    expect(nvda.grade).toBe("C");
  });

  it("flags funding that changed sign since the snapshot a day ago", () => {
    const dayAgoRates = { "phoenix|JUP": -0.001, "pacifica|JUP-PERP_USDC": 0.002 };
    const flipped = buildSpotRows({ markets, weeks: WEEKS, quotes: QUOTES, now: TUESDAY_NOON_ET, dayAgoRates });
    expect(flipped.find((r) => r.symbol === "JUP")!.flags).toEqual(["fundingFlipped"]);
    expect(flipped.find((r) => r.symbol === "JUP-PERP_USDC")!.flags).toEqual([]);
  });

  it("links the venue's market page", () => {
    expect(row("pacifica", "JUP-PERP_USDC").marketUrl).toBe("https://app.pacifica.fi/trade/JUP");
  });
});

describe("bestSpotRow", () => {
  it("suggests the best-paying coin with a spot quote, enough liquidity and no flags", () => {
    expect(bestSpotRow(rows)?.key).toBe("phoenix|JUP");
  });

  it("skips thin, flagged, unquoted, TradFi and non-paying rows", () => {
    const tweaked = rows.map((r) => {
      if (r.key === "phoenix|JUP") return { ...r, openInterestUsd: 10 }; // thin
      if (r.key === "gmx-perpetuals-v2-solana|BONK/USD[USDC-USDC]") return { ...r, netApr: 0.9 }; // flagged, no quote
      if (r.key === "pacifica|JUP-PERP_USDC") return { ...r, netApr: 0.05 };
      return r; // NVDA is TradFi
    });
    expect(bestSpotRow(tweaked)?.key).toBe("pacifica|JUP-PERP_USDC");
    expect(bestSpotRow(rows.map((r) => ({ ...r, netApr: -0.01 })))).toBeNull();
  });
});

describe("bestFirst", () => {
  it("puts known low risk first, then net APR; building and unquoted rows last", () => {
    const tweaked = rows.map((r) => (r.status === "building" ? { ...r, netApr: 0.9 } : r));
    expect(bestFirst(tweaked).map((r) => r.status === "graded" ? r.grade : r.status)).toEqual([
      "A",
      "B",
      "building",
      "no-quote",
    ]);
    const twoA = [{ ...row("phoenix", "JUP"), key: "low", netApr: 0.1 }, { ...row("phoenix", "JUP"), key: "high", netApr: 0.3 }];
    expect(bestFirst(twoA).map((r) => r.key)).toEqual(["high", "low"]);
  });
});

describe("filterRows", () => {
  const all: RowFilters = { query: "", marketType: "all", venueIds: null, watchlist: null, hideFlags: [] };

  it("searches symbol and name, ignoring case", () => {
    expect(filterRows(rows, { ...all, query: "jupit" }).map((r) => r.asset.symbol)).toEqual(["JUP", "JUP"]);
    expect(filterRows(rows, { ...all, query: "nvda" })).toHaveLength(1);
  });

  it("splits crypto from TradFi", () => {
    expect(filterRows(rows, { ...all, marketType: "tradfi" }).map((r) => r.asset.symbol)).toEqual(["NVDA"]);
    expect(filterRows(rows, { ...all, marketType: "crypto" })).toHaveLength(3);
  });

  it("keeps only the chosen venues", () => {
    expect(filterRows(rows, { ...all, venueIds: ["pacifica"] }).map((r) => r.venue.id)).toEqual(["pacifica"]);
    expect(filterRows(rows, { ...all, venueIds: [] })).toEqual([]);
  });

  it("keeps only starred coins when watchlist-only is on", () => {
    expect(filterRows(rows, { ...all, watchlist: ["coin:bonk"] }).map((r) => r.asset.symbol)).toEqual(["BONK"]);
    expect(filterRows(rows, { ...all, watchlist: [] })).toEqual([]);
  });

  it("hides rows with the chosen flags", () => {
    expect(filterRows(rows, { ...all, hideFlags: ["borrowFee"] }).some((r) => r.venue.id === "gmx-perpetuals-v2-solana")).toBe(false);
  });
});

describe("buildPairs", () => {
  it("pairs a coin's highest and lowest rate on two different venues", () => {
    const [jup] = buildPairs(markets);
    expect(jup.short.venue.id).toBe("phoenix");
    expect(jup.long.venue.id).toBe("pacifica");
    expect(jup.spreadApr).toBeCloseTo(0.5256 - 0.0876, 12);
    expect(jup.dailyUsd).toBeCloseTo((10_000 * (0.5256 - 0.0876)) / 365, 9);
    // Short leg 0.2002 vs long 0.2000: +0.1%.
    expect(jup.priceDifference).toBeCloseTo(0.001, 9);
  });

  it("skips coins on only one venue", () => {
    expect(buildPairs(markets).map((p) => p.asset.symbol)).toEqual(["JUP"]);
  });

  it("re-pairs within the chosen venues only", () => {
    expect(buildPairs(markets, ["phoenix", "bulk"])).toEqual([]);
  });

  it("flags pairs with a thin leg or a borrow-fee venue", () => {
    const pairMarkets = toMarkets(
      [
        ticker("phoenix", "BONK", { coinId: "bonk" }, 0.001),
        ticker("gmx-perpetuals-v2-solana", "BONK/USD[USDC-USDC]", { coinId: "bonk" }, 0.004, { openInterestUsd: 2 }),
        ticker("phoenix", "SOL", { coinId: "sol" }, 0.003),
        ticker("pacifica", "SOL-PERP_USDC", { coinId: "sol" }, 0.001),
      ],
      coins,
      rwas
    );
    const flagsOf = (symbol: string) => buildPairs(pairMarkets).find((p) => p.asset.symbol === symbol)!.flags;
    expect(flagsOf("BONK")).toEqual(["thinBook", "borrowFee"]);
    expect(flagsOf("SOL")).toEqual([]);
  });
});

describe("buildPairs with thin or borrow-fee legs", () => {
  const legs = toMarkets(
    [
      ticker("phoenix", "BONK", { coinId: "bonk" }, 0.002),
      ticker("gmx-perpetuals-v2-solana", "BONK/USD[USDC-USDC]", { coinId: "bonk" }, 0.01, { openInterestUsd: 2 }),
      ticker("pacifica", "BONK-PERP_USDC", { coinId: "bonk" }, -0.001),
    ],
    coins,
    rwas
  );

  it("prefers a coin's best pair without flags over a wider flagged one", () => {
    const [bonk] = buildPairs(legs);
    expect([bonk.short.venue.id, bonk.long.venue.id]).toEqual(["phoenix", "pacifica"]);
    expect(bonk.flags).toEqual([]);
  });

  it("falls back to the flagged pair when the coin has no clean one", () => {
    const [bonk] = buildPairs(legs, ["gmx-perpetuals-v2-solana", "pacifica"]);
    expect(bonk.short.venue.id).toBe("gmx-perpetuals-v2-solana");
    expect(bonk.flags).toEqual(["thinBook", "borrowFee"]);
  });
});

describe("pairsBestFirst", () => {
  it("puts unflagged pairs first, each group by spread", () => {
    const [jup] = buildPairs(markets);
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
