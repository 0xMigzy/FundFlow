import { describe, expect, it } from "vitest";

import { marketMedians } from "./benchmark";
import type { PerpTicker } from "./coingecko";
import { NO_INTERVALS } from "./funding-intervals";
import { otherVenueMarkets } from "./other-venues";
import krakenCoinGecko from "./__fixtures__/venues/kraken-coingecko-derivatives.json";
import krakenXmrHistory from "./__fixtures__/venues/kraken-historical-funding-xmr.json";
import krakenTickers from "./__fixtures__/venues/kraken-tickers.json";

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

// Recorded 14 Dec 2026 ~13:10 UTC: CoinGecko /derivatives for Kraken, and
// Kraken's own /derivatives/api/v3/tickers and v4/historicalfundingrates.
// Kraken quotes two rates: `fundingRate`, absolute (USD per contract per
// hour), and the relative rate (`relativeFundingRate`, the absolute rate over
// the price). CoinGecko's funding_rate for Kraken is that relative rate in
// percent per hour, so FundFlow's hourly rate must match Kraken's relative
// rate, never the absolute one.
describe("Kraken funding units", () => {
  const tickers: PerpTicker[] = krakenCoinGecko.map((t) => ({
    venueId: t.exchange_id,
    symbol: t.symbol,
    indexId: t.index_id,
    coinId: t.coin_id,
    rwaId: t.rwa_id,
    fundingRatePercent: t.funding_rate,
    spreadPercent: t.spread,
    openInterestUsd: t.open_interest,
    volume24hUsd: t.volume_24h,
    priceUsd: Number(t.price),
  }));
  const { markets } = otherVenueMarkets({
    solanaMarkets: solana("backpack-futures", ["coin:monero", "coin:solana", "coin:cardano", "coin:bitcoin"]),
    tickers,
    intervals: NO_INTERVALS,
  });
  const hourly = (symbol: string) => markets.find((m) => m.symbol === symbol)!.hourlyRate;

  it("reads Kraken's relative rate per hour, as Kraken's own API reports it", () => {
    for (const k of krakenTickers.tickers) {
      const relative = k.fundingRate / k.markPrice;
      expect(Math.abs(hourly(k.symbol) / relative - 1)).toBeLessThan(0.01);
    }
  });

  it("puts XMR at Kraken's recorded rate: −0.0725% an hour, −0.58% per 8 h", () => {
    const settled = krakenXmrHistory.rates.at(-1)!;
    expect(hourly("PF_XMRUSD")).toBeCloseTo(settled.relativeFundingRate, 5);
    expect(hourly("PF_XMRUSD") * 8 * 100).toBeCloseTo(-0.58, 2);
    // The absolute rate read as a percentage would be −0.25% an hour.
    expect(Math.abs(hourly("PF_XMRUSD"))).toBeLessThan(Math.abs(settled.fundingRate) / 100 / 3);
  });
});
