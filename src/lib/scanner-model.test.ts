import { describe, expect, it } from "vitest";
import type { AssetInfo, RwaInfo } from "./coingecko";
import type { IntervalTicker } from "./funding-intervals";
import { toMarkets } from "./overview-model";
import type { MarginOption } from "./hedge-row";
import { rowReturn } from "./math";
import {
  buildEfficientRows,
  buildSpotRows,
  DATA_DELAYED_AFTER_MS,
  filterRows,
  isDataDelayed,
  isSpotLegVerified,
  SPOT_PRICE_MAX_DEVIATION,
  topSpotRow,
  xstockCoinId,
  type RowFilters,
} from "./scanner-model";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "./spot-quotes";
import { EXAMPLE_HOLD_DAYS } from "./earn-view";
import { historyKey, venueById } from "./venues";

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
  it("lists only Phoenix markets whose Jupiter token passed the checks, best return on capital first", () => {
    // Backpack's JUP: not Phoenix. SOL: stale mint. BONK: no Solana token.
    expect(rows.map((r) => `${r.venue.id}:${r.symbol}`)).toEqual(["phoenix:JUP", "phoenix:NVDA"]);
  });

  it("ranks by return on capital alone, even above a market whose risk is already graded", () => {
    // JUP has no history yet (building); NVDA is graded B. JUP still pays more after fees.
    const mixed = buildSpotRows({ ...input, weeks: { [historyKey("phoenix", "NVDA")]: steadyWeek } });
    expect(mixed.map((r) => `${r.symbol}:${r.status}`)).toEqual(["JUP:building", "NVDA:graded"]);
  });

  it("prices fees in bps from Phoenix's fee, spread and the stored Jupiter round trip", () => {
    // Phoenix: 7 bps + no reported spread + 18.5 bps spot = 25.5 bps.
    expect(row("JUP").feesBps).toBeCloseTo(25.5, 9);
    // $2.55 of fees ÷ $1.44 a day on $1,000.
    expect(row("JUP").breakEvenDays).toBeCloseTo(2.55 / 1.44, 9);
    // Returns over the 7-day example hold: $10.08 of funding less $2.55 of fees.
    expect(EXAMPLE_HOLD_DAYS).toBe(7);
    expect(row("JUP").netApr).toBeCloseTo(((10.08 - 2.55) / 1000) * (365 / 7), 9);
    // Return on capital: the same over the $2,000 the hedge ties up (spot + USDC margin).
    expect(row("JUP").returnOnCapital).toBeCloseTo(((10.08 - 2.55) / 2000) * (365 / 7), 9);
    expect(row("JUP")).toMatchObject({ margin: "USDC", kind: "standard", stakingYield: null, capitalPerDollar: 2, marginOption: null, marginOptions: [] });
  });

  it("lists a market whose fees outrun 7 days of funding, with its negative return, last", () => {
    // 500 bps of Jupiter round trip on NVDA: $50.70 of fees against $3.36 of funding over 7 days.
    const costly = buildSpotRows({ ...input, quotes: { ...QUOTES, "rwa:nvidia": quote("NVDAxmint", 500, 129, 128.5) } });
    expect(costly.map((r) => r.symbol)).toEqual(["JUP", "NVDA"]);
    expect(costly[1].returnOnCapital).toBeLessThan(0);
  });

  it("keeps a hedge that pays back only after the 7-day example hold: the hold is never a filter", () => {
    // NVDA: 7 bps + 30 bps of round trip = $3.70 of fees against $0.48 of funding a day: 7.7 days to pay back.
    const slow = buildSpotRows({ ...input, quotes: { ...QUOTES, "rwa:nvidia": quote("NVDAxmint", 30, 129, 128.5) } });
    const nvda = slow.find((r) => r.symbol === "NVDA")!;
    expect(nvda.breakEvenDays).toBeCloseTo(3.7 / 0.48, 9);
    expect(nvda.returnOnCapital).toBeLessThan(0);
  });

  it("leaves out a market whose funding doesn't pay shorts", () => {
    const paysLongs = markets.map((m) => (m.venue.id === "phoenix" && m.symbol === "JUP" ? { ...m, hourlyRate: -0.00001, apr: -0.0876 } : m));
    expect(buildSpotRows({ ...input, markets: paysLongs }).map((r) => r.symbol)).toEqual(["NVDA"]);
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

describe("buildEfficientRows", () => {
  const option = (o: Partial<MarginOption> & Pick<MarginOption, "token" | "perpSymbol" | "kind">): MarginOption => ({
    mint: `${o.token}mint`,
    decimals: 9,
    discountBps: 2_000,
    globalHeadroomUnits: "1000000000000",
    exchangeRate: null,
    stakingYield: null,
    peg: null,
    exitLiquidityUsd: 50_000_000,
    native: false,
    buildable: false,
    spotCostBps: 10,
    ...o,
  });
  const JITOSOL = option({ token: "JitoSOL", perpSymbol: "SOL", kind: "staked", exchangeRate: 1.3, stakingYield: 0.06, peg: { gap: -0.001, flagged: false }, buildable: true });
  const SOL = option({ token: "SOL", perpSymbol: "SOL", kind: "efficient", native: true });
  // Phoenix ETH pays shorts 0.0001%/h: $0.17 over 7 days against $1.70 of fees, so its row shows a negative return.
  const WETH = option({ token: "wETH", perpSymbol: "ETH", kind: "efficient", discountBps: 2_500, peg: { gap: 0.008, flagged: true } });
  const NO_QUOTE = option({ token: "hSOL", perpSymbol: "SOL", kind: "staked", spotCostBps: null });
  const NO_MARKET = option({ token: "cbBTC", perpSymbol: "BTC", kind: "efficient" });
  const eth = (pctPerHour: number) => toMarkets([ticker("phoenix", "ETH", { coinId: "eth" }, pctPerHour)], { eth: { symbol: "ETH", name: "Ethereum", image: "https://img/eth.png" } }, {});
  const withEth = [...markets, ...eth(0.0001)];
  const efficient = buildEfficientRows({
    markets: withEth,
    weeks: WEEKS,
    now: TUESDAY_NOON_ET,
    marginOptions: [JITOSOL, SOL, WETH, NO_QUOTE, NO_MARKET],
  });
  const byToken = (token: string) => efficient.find((r) => r.margin === token)!;

  it("lists every market × margin token with a Jupiter quote whose funding pays shorts, best return on capital first", () => {
    expect(efficient.map((r) => r.key)).toEqual(["phoenix|SOL:JitoSOL", "phoenix|SOL:SOL", "phoenix|ETH:wETH"]);
    expect(byToken("wETH").returnOnCapital).toBeLessThan(0);
  });

  it("leaves out a margin token whose market pays longs", () => {
    const paysLongs = buildEfficientRows({ markets: [...markets, ...eth(-0.001)], weeks: WEEKS, now: TUESDAY_NOON_ET, marginOptions: [JITOSOL, WETH] });
    expect(paysLongs.map((r) => r.margin)).toEqual(["JitoSOL"]);
  });

  it("carries what any hold's return is recomputed from, and its returns over the 7-day example hold", () => {
    const jito = byToken("JitoSOL");
    // Phoenix 7 bps + 10 bps JitoSOL round trip; 1.2 per $1 hedged (20% haircut); staking counts.
    expect(jito).toMatchObject({ kind: "staked", feesBps: 17, stakingYield: 0.06, capitalPerDollar: 1.2, marginOption: JITOSOL });
    const r = rowReturn(jito, EXAMPLE_HOLD_DAYS);
    expect(jito.netApr).toBeCloseTo(r.netApr, 12);
    expect(jito.returnOnCapital).toBeCloseTo(r.returnOnCapital!, 12);
    // 0.004%/h is 35.04% a year; fees 0.17% over 7 days; staking 6%.
    expect(jito.netApr).toBeCloseTo(0.3504 - 0.0017 * (365 / 7) + 0.06, 9);
    expect(byToken("SOL")).toMatchObject({ kind: "efficient", stakingYield: null, capitalPerDollar: 1.2 });
    expect(byToken("wETH").capitalPerDollar).toBe(1.25);
  });

  it("offers every margin token of the market's perp, the higher staking yield first", () => {
    expect(byToken("SOL").marginOptions.map((o) => o.token)).toEqual(["JitoSOL", "SOL", "hSOL"]);
    const standard = buildSpotRows({ ...input, spotMints: { ...MINTS, "coin:sol": "OLDmint" }, marginOptions: [JITOSOL, SOL, WETH] });
    expect(standard.find((r) => r.symbol === "SOL")?.marginOptions.map((o) => o.token)).toEqual(["JitoSOL", "SOL"]);
  });

  it("counts the margin token's peg and exit liquidity in its checks and grade", () => {
    const eth = byToken("wETH");
    expect(eth.checks.peg).toEqual({ gap: 0.008, flagged: true, margin: { symbol: "wETH", limit: 0.005 } });
    expect(eth.checks.exitLiquidity).toMatchObject({ liquidityUsd: 50_000_000 });
    expect(eth.failed.map((f) => f.check)).toContain("peg");
    expect(byToken("JitoSOL").failed.map((f) => f.check)).not.toContain("peg");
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
  it("is the first coin, or first TradFi market, in Earn's order", () => {
    expect(topSpotRow(rows, "coin")?.symbol).toBe("JUP");
    expect(topSpotRow(rows, "rwa")?.symbol).toBe("NVDA");
  });

  it("is null when there is no row of that kind", () => {
    expect(topSpotRow(rows.filter((r) => r.asset.kind === "coin"), "rwa")).toBeNull();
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
