import { describe, expect, it } from "vitest";

import type { PerpTicker, RwaInfo } from "./coingecko";
import { toMarkets } from "./discover-model";
import { NO_INTERVALS, type IntervalTicker } from "./funding-intervals";
import { buildPairData } from "./pair-data";

// Shaped like CoinGecko /derivatives on 10 Dec 2026; rates chosen for easy sums.
const base = { spreadPercent: null, openInterestUsd: 5_000_000, volume24hUsd: 5_000_000, priceUsd: 655 };
const backpackMeta: IntervalTicker = {
  ...base,
  venueId: "backpack-futures",
  symbol: "META.US_USDC_PERP",
  indexId: "META.US",
  coinId: null,
  rwaId: "meta-platforms",
  fundingRatePercent: 0.000625,
  fundingIntervalHours: 1,
  takerFeeBps: 5,
};
const phoenixMetaDao: IntervalTicker = {
  ...base,
  venueId: "phoenix",
  symbol: "METADAO",
  indexId: "METADAO",
  coinId: "meta-2-2",
  rwaId: null,
  fundingRatePercent: 0.0389,
  fundingIntervalHours: 1,
  takerFeeBps: 3.5,
  priceUsd: 1.87,
};
const krakenMeta: PerpTicker = {
  ...base,
  venueId: "kraken_futures",
  symbol: "PF_METAXUSD",
  indexId: "METAX",
  coinId: null,
  rwaId: "meta-platforms",
  fundingRatePercent: 0.002,
};
const rwas: Record<string, RwaInfo> = {
  "meta-platforms": { symbol: "META", name: "Meta Platforms", image: "https://img/meta.png", assetType: "stock" },
};
const coins = { "meta-2-2": { symbol: "META", name: "MetaDAO", image: "https://img/metadao.png" } };

function pairs(otherTickers: PerpTicker[]) {
  const { universe } = buildPairData({
    solanaMarkets: toMarkets([backpackMeta, phoenixMetaDao], coins, rwas),
    fetchedAt: 0,
    otherTickers,
    otherFetchedAt: 0,
    intervals: NO_INTERVALS,
    logos: {},
    weeks: {},
    now: new Date("2026-12-08T17:00:00Z"),
  });
  return universe.candidates.map(([s, l]) => [universe.markets[s].venue, universe.markets[l].venue, universe.markets[s].asset]);
}

describe("buildPairData asset matching", () => {
  it("pairs Backpack's META with Kraken's only when CoinGecko gives both the same rwa_id", () => {
    expect(pairs([krakenMeta])).toEqual([["kraken_futures", "backpack-futures", "rwa:meta-platforms"]]);
  });

  it("never pairs on a ticker match alone", () => {
    // Kraken's METAX without an rwa_id, or a coin that happens to be called META.
    expect(pairs([{ ...krakenMeta, rwaId: null }])).toEqual([]);
    expect(pairs([{ ...krakenMeta, rwaId: null, coinId: "meta-2-2" }]).map((p) => p[2])).toEqual(["coin:meta-2-2"]);
  });
});
