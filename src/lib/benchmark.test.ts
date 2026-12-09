import { describe, expect, it } from "vitest";

import { BENCHMARK_MIN_VENUES, benchmarkMarkets, marketBenchmarks } from "./benchmark";
import type { PerpTicker } from "./coingecko";
import { intervalKey, type StoredIntervals } from "./funding-intervals";

// Test inputs shaped like CoinGecko /derivatives rows; rates chosen so the APRs are easy to check:
// 0.001% an hour = 8.76% APR.
function ticker(venueId: string, symbol: string, ids: { coinId?: string; rwaId?: string; indexId?: string }, pctPerInterval: number, openInterestUsd = 1_000_000): PerpTicker {
  return {
    venueId,
    symbol,
    indexId: ids.indexId ?? symbol,
    coinId: ids.coinId ?? null,
    rwaId: ids.rwaId ?? null,
    fundingRatePercent: pctPerInterval,
    spreadPercent: null,
    openInterestUsd,
    volume24hUsd: 0,
    priceUsd: null,
  };
}

const ASSETS = [
  { key: "coin:jupiter", kind: "coin" as const, symbol: "JUP" },
  { key: "coin:solana", kind: "coin" as const, symbol: "SOL" },
  { key: "rwa:nvidia", kind: "rwa" as const, symbol: "NVDA" },
];

// Binance lists JUPUSDT at 4 hours; OKX's list hasn't been read, so its markets aren't verified.
const INTERVALS: StoredIntervals = {
  markets: { [intervalKey("binance_futures", "JUPUSDT")]: { hours: 4 } },
  venues: new Set(["binance_futures"]),
};

describe("benchmarkMarkets", () => {
  it("turns each rate into an hourly rate with its own market's interval", () => {
    const markets = benchmarkMarkets(
      ASSETS,
      [
        ticker("binance_futures", "JUPUSDT", { coinId: "jupiter" }, 0.004), // per 4h
        ticker("bitfinex_futures", "JUPF0:USTF0", { coinId: "jupiter" }, 0.008), // per 8h (fixed)
        ticker("hyperliquid", "JUP-USD", { coinId: "jupiter" }, 0.001), // per 1h (fixed)
      ],
      INTERVALS
    );
    expect(markets.map((m) => [m.venueId, m.hourlyRate])).toEqual([
      ["binance_futures", expect.closeTo(0.00001, 15)],
      ["bitfinex_futures", expect.closeTo(0.00001, 15)],
      ["hyperliquid", expect.closeTo(0.00001, 15)],
    ]);
  });

  it("leaves out Phoenix, markets with an unverified interval and assets Phoenix doesn't list", () => {
    const markets = benchmarkMarkets(
      ASSETS,
      [
        ticker("phoenix", "JUP", { coinId: "jupiter" }, 0.001),
        ticker("okex_swap", "JUP-USDT-SWAP", { coinId: "jupiter" }, 0.001),
        ticker("hyperliquid", "DOGE-USD", { coinId: "dogecoin" }, 0.001),
      ],
      INTERVALS
    );
    expect(markets).toEqual([]);
  });

  it("matches a stock a venue lists without an rwa_id on its base symbol", () => {
    const [m] = benchmarkMarkets(ASSETS, [ticker("hyperliquid", "XYZ:NVDA-USD", { indexId: "XYZ:NVDA" }, 0.001)], INTERVALS);
    expect(m.assetKey).toBe("rwa:nvidia");
  });
});

describe("marketBenchmarks", () => {
  const at = (venueId: string, assetKey: string, aprHourlyPct: number, openInterestUsd = 1_000_000) => ({
    assetKey,
    venueId,
    symbol: `${venueId}:${assetKey}`,
    hourlyRate: aprHourlyPct / 100,
    openInterestUsd,
  });

  it("takes the median APR across venues, each venue once at its deepest market", () => {
    const benchmarks = marketBenchmarks([
      at("hyperliquid", "coin:jupiter", 0.001),
      at("bybit", "coin:jupiter", 0.002),
      // Bybit's second JUP market is shallower: it doesn't count.
      at("bybit", "coin:jupiter", 0.05, 10),
      at("bitfinex_futures", "coin:jupiter", 0.004),
      at("aster", "coin:jupiter", 0.003),
    ]);
    // 8.76%, 17.52%, 26.28%, 35.04% → median (17.52 + 26.28) ÷ 2 = 21.9%.
    expect(benchmarks["coin:jupiter"]).toEqual({ medianApr: expect.closeTo(0.219, 12), venues: 4 });
  });

  it(`needs at least ${BENCHMARK_MIN_VENUES} venues`, () => {
    const two = marketBenchmarks([at("hyperliquid", "coin:solana", 0.001), at("bybit", "coin:solana", 0.002), at("bybit", "coin:solana", 0.003, 5)]);
    expect(two["coin:solana"]).toBeUndefined();
    const three = marketBenchmarks([at("hyperliquid", "coin:solana", 0.001), at("bybit", "coin:solana", -0.002), at("aster", "coin:solana", 0.003)]);
    expect(three["coin:solana"]).toEqual({ medianApr: expect.closeTo(0.0876, 12), venues: 3 });
  });
});
