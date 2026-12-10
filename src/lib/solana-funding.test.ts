import { describe, expect, it } from "vitest";

import backpack from "./__fixtures__/venues/backpack-mark-prices.json";
import bulk from "./__fixtures__/venues/bulk-stats.json";
import pacifica from "./__fixtures__/venues/pacifica-prices.json";
import phoenix from "./__fixtures__/venues/phoenix-stats.json";
import type { IntervalTicker } from "./funding-intervals";
import { liveRateKey, parseBackpackMarkPrices, parseBulkStats, parsePacificaPrices, parsePhoenixMarks, parsePhoenixStats, withVenueFunding } from "./solana-funding";

// Each venue's own all-markets endpoint, recorded 9 Dec 2026 and trimmed.
describe("Solana venues' own funding rates, as a fraction per hour", () => {
  it("reads Phoenix's percent per hour", () => {
    const rates = parsePhoenixStats(phoenix);
    expect(rates.BTC).toBeCloseTo(0.0000124515051998, 15);
    expect(rates.KBONK).toBeCloseTo(-0.000117873959231, 15);
  });

  it("reads Phoenix's mark prices for the entry-basis check", () => {
    const marks = parsePhoenixMarks(phoenix);
    expect(marks.SOL).toBe(62.33);
    expect(marks.KBONK).toBe(0.001935);
  });

  it("reads Pacifica's, BULK's and Backpack's fractions per hour", () => {
    expect(parsePacificaPrices(pacifica).BTC).toBeCloseTo(-0.00001423, 12);
    expect(parseBulkStats(bulk)["MU-USD"]).toBe(0.0000125);
    const backpackRates = parseBackpackMarkPrices(backpack);
    expect(backpackRates.KBONK_USDC_PERP).toBeCloseTo(-0.0001379611086883, 15);
    expect(Object.keys(backpackRates).every((k) => k.endsWith("_PERP"))).toBe(true);
  });

  it("finds a CoinGecko symbol in its venue's rates", () => {
    expect(liveRateKey("pacifica", "BTC-PERP_USDC")).toBe("BTC");
    expect(liveRateKey("phoenix", "KBONK")).toBe("KBONK");
    expect(liveRateKey("backpack-futures", "KBONK_USDC_PERP")).toBe("KBONK_USDC_PERP");
  });
});

describe("withVenueFunding", () => {
  const ticker = (venueId: string, symbol: string, intervalHours: number): IntervalTicker => ({
    venueId,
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

  it("swaps in the venue's own rate as percent per the market's interval", () => {
    const [phx, pac] = withVenueFunding([ticker("phoenix", "BTC", 1), ticker("pacifica", "BTC-PERP_USDC", 1)], {
      phoenix: parsePhoenixStats(phoenix),
      pacifica: parsePacificaPrices(pacifica),
    });
    expect(phx.fundingRatePercent).toBeCloseTo(0.00124515051998, 12);
    expect(pac.fundingRatePercent).toBeCloseTo(-0.001423, 12);
    // A 4-hour market would quote four hours' worth.
    expect(withVenueFunding([ticker("phoenix", "BTC", 4)], { phoenix: { BTC: 0.00001 } })[0].fundingRatePercent).toBeCloseTo(0.004, 12);
  });

  it("keeps CoinGecko's rate where the venue's API didn't answer or lacks the market", () => {
    const [t] = withVenueFunding([ticker("bulk", "BTC-USD", 1)], { bulk: {} });
    expect(t.fundingRatePercent).toBe(0.001);
    expect(withVenueFunding([ticker("bulk", "BTC-USD", 1)], {})[0].fundingRatePercent).toBe(0.001);
  });
});
