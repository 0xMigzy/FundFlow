import { describe, expect, it } from "vitest";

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

const phoenix = (keys: string[]) => keys.map((key) => ({ venue: { id: "phoenix" }, asset: { key } }));
const assets = (tickers: PerpTicker[], keys: string[]) =>
  otherVenueMarkets({ solanaMarkets: phoenix(keys), tickers, intervals: NO_INTERVALS }).markets.map((m) => m.asset);

describe("otherVenueMarkets asset matching", () => {
  it("matches another venue's market only when CoinGecko gives it the same id as the Phoenix market", () => {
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
});
