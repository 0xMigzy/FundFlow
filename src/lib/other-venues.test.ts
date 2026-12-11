import { describe, expect, it } from "vitest";

import { marketMedians } from "./benchmark";
import type { PerpTicker } from "./coingecko";
import { NO_INTERVALS } from "./funding-intervals";
import { otherVenueMarkets } from "./other-venues";

// Shaped like CoinGecko /derivatives on 10 Dec 2026.
const krakenMeta: PerpTicker = {
  venueId: "kraken_futures",
  symbol: "PF_METAXUSD",
  indexId: "METAX",
  coinId: null,
  rwaId: "meta-platforms",
  fundingRatePercent: 0.002,
  spreadPercent: null,
  openInterestUsd: 5_000_000,
  volume24hUsd: 5_000_000,
  priceUsd: 655,
};

const solana = (venue: string, keys: string[], symbol = "X") => keys.map((key) => ({ venue: { id: venue }, symbol, asset: { key } }));
const assets = (tickers: PerpTicker[], keys: string[]) =>
  otherVenueMarkets({ solanaMarkets: solana("phoenix", keys), tickers, intervals: NO_INTERVALS }).markets.map((m) => m.asset);

describe("otherVenueMarkets asset matching", () => {
  it("matches another venue's market only when CoinGecko gives it the same id as the Solana market", () => {
    expect(assets([krakenMeta], ["rwa:meta-platforms"])).toEqual(["rwa:meta-platforms"]);
    expect(assets([krakenMeta], ["coin:meta-2-2"])).toEqual([]);
  });

  it("never matches on a ticker alone", () => {
    expect(assets([{ ...krakenMeta, rwaId: null }], ["rwa:meta-platforms"])).toEqual([]);
    expect(assets([{ ...krakenMeta, rwaId: null, coinId: "meta-2-2" }], ["rwa:meta-platforms", "coin:meta-2-2"])).toEqual(["coin:meta-2-2"]);
  });

  it("leaves out Solana venues' tickers", () => {
    expect(assets([{ ...krakenMeta, venueId: "phoenix" }], ["rwa:meta-platforms"])).toEqual([]);
  });

  it("matches assets any Solana venue lists, not only Phoenix's", () => {
    const { markets } = otherVenueMarkets({ solanaMarkets: solana("backpack-futures", ["rwa:meta-platforms"]), tickers: [krakenMeta], intervals: NO_INTERVALS });
    expect(markets.map((m) => [m.venue, m.asset, m.routeAsset])).toEqual([["kraken_futures", "rwa:meta-platforms", "rwa:meta-platforms"]]);
  });

  it("matches a 1000-unit contract to the coin when CoinGecko ids and the symbol agree (Lighter 1000BONK_USDC vs Backpack's bonk)", () => {
    // Lighter's 1000BONK_USDC is CoinGecko coin "1000bonk"; Backpack's KBONK_USDC_PERP is "bonk" (11 Dec 2026).
    const lighter: PerpTicker = { ...krakenMeta, venueId: "lighter", symbol: "1000BONK_USDC", indexId: "1000BONK", coinId: "1000bonk", rwaId: null };
    const solanaMarkets = solana("backpack-futures", ["coin:bonk"], "KBONK_USDC_PERP");
    expect(otherVenueMarkets({ solanaMarkets, tickers: [lighter], intervals: NO_INTERVALS }).markets.map((m) => [m.asset, m.routeAsset])).toEqual([
      ["coin:1000bonk", "coin:bonk"],
    ]);
    // Without the 1000 in the symbol the contract size isn't confirmed: no match.
    expect(otherVenueMarkets({ solanaMarkets, tickers: [{ ...lighter, symbol: "BONK_USDC" }], intervals: NO_INTERVALS }).markets).toEqual([]);
  });
});

describe("market medians when more assets are matched", () => {
  // Hourly venues (verified intervals without stored data) so every rate counts.
  const ticker = (venueId: string, coinId: string, percent: number): PerpTicker => ({
    ...krakenMeta,
    venueId,
    symbol: `${coinId.toUpperCase()}-USD`,
    indexId: coinId.toUpperCase(),
    coinId,
    rwaId: null,
    fundingRatePercent: percent,
  });
  const tickers = [
    ticker("hyperliquid", "solana", 0.001),
    ticker("kraken_futures", "solana", 0.002),
    ticker("dydx_chain", "solana", 0.004),
    ticker("hyperliquid", "jito", 0.003),
    ticker("kraken_futures", "jito", 0.005),
    ticker("dydx_chain", "jito", 0.001),
  ];

  it("leaves Earn's medians for Phoenix's assets exactly as they were", () => {
    const phoenixOnly = otherVenueMarkets({ solanaMarkets: solana("phoenix", ["coin:solana"]), tickers, intervals: NO_INTERVALS });
    const allSolana = otherVenueMarkets({
      solanaMarkets: [...solana("phoenix", ["coin:solana"]), ...solana("bulk", ["coin:jito"])],
      tickers,
      intervals: NO_INTERVALS,
    });
    const before = marketMedians(phoenixOnly.markets, phoenixOnly.venues);
    const after = marketMedians(allSolana.markets, allSolana.venues);
    expect(Object.keys(before)).toEqual(["coin:solana"]);
    expect(after["coin:solana"]).toEqual(before["coin:solana"]);
    // 0.002% an hour is the middle of 0.001, 0.002 and 0.004: 17.52% APR.
    expect(before["coin:solana"].medianApr).toBeCloseTo(0.1752, 10);
    expect(after["coin:jito"]).toEqual({ medianApr: expect.closeTo(0.2628, 10), venues: 3 });
  });
});
