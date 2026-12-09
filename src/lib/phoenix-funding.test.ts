import { describe, expect, it } from "vitest";

import phoenix from "./__fixtures__/venues/phoenix-stats.json";
import type { IntervalTicker } from "./funding-intervals";
import { parsePhoenixStats, withPhoenixFunding } from "./phoenix-funding";

// Phoenix's all-markets endpoint, recorded 9 Dec 2026 and trimmed.
describe("parsePhoenixStats", () => {
  it("reads Phoenix's percent per hour as a fraction per hour, keyed by upper-case symbol", () => {
    const rates = parsePhoenixStats(phoenix);
    expect(rates.BTC).toBeCloseTo(0.0000124515051998, 15);
    expect(rates.KBONK).toBeCloseTo(-0.000117873959231, 15);
  });
});

describe("withPhoenixFunding", () => {
  const ticker = (symbol: string, intervalHours: number): IntervalTicker => ({
    venueId: "phoenix",
    symbol,
    indexId: symbol,
    coinId: "bitcoin",
    rwaId: null,
    fundingRatePercent: 0.001,
    spreadPercent: null,
    openInterestUsd: 0,
    volume24hUsd: 0,
    priceUsd: null,
    fundingIntervalHours: intervalHours,
    takerFeeBps: 3.5,
  });

  it("swaps in Phoenix's own rate as percent per the market's interval", () => {
    expect(withPhoenixFunding([ticker("BTC", 1)], parsePhoenixStats(phoenix))[0].fundingRatePercent).toBeCloseTo(0.00124515051998, 12);
    // A 4-hour market would quote four hours' worth.
    expect(withPhoenixFunding([ticker("BTC", 4)], { BTC: 0.00001 })[0].fundingRatePercent).toBeCloseTo(0.004, 12);
  });

  it("keeps CoinGecko's rate where Phoenix didn't answer or lacks the market", () => {
    expect(withPhoenixFunding([ticker("BTC", 1)], null)[0].fundingRatePercent).toBe(0.001);
    expect(withPhoenixFunding([ticker("ETH", 1)], { BTC: 0.00001 })[0].fundingRatePercent).toBe(0.001);
  });
});
