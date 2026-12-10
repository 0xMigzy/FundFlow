import { describe, expect, it } from "vitest";

import { BENCHMARK_MIN_VENUES, marketMedians } from "./benchmark";

// Hourly rates chosen for easy APRs: 0.00001 an hour = 8.76% APR.
const at = (venue: string, asset: string, hourlyRate: number, extra: { openInterestUsd?: number; lowPrecision?: boolean } = {}) => ({
  asset,
  venue,
  hourlyRate,
  openInterestUsd: extra.openInterestUsd ?? 1_000_000,
  lowPrecision: extra.lowPrecision ?? false,
});
const venues = [
  { id: "binance_futures", type: "cex", status: "ranked" },
  { id: "bybit", type: "cex", status: "ranked" },
  { id: "hyperliquid", type: "dex", status: "ranked" },
  { id: "aster", type: "dex", status: "ranked" },
  { id: "lighter", type: "dex", status: "lowPrecision" },
  { id: "bulk", type: "solana", status: "ranked" },
];

describe("marketMedians", () => {
  it("takes the median APR across ranked non-Solana venues, each once at its deepest market", () => {
    const medians = marketMedians(
      [
        at("binance_futures", "coin:jupiter", 0.00001),
        at("bybit", "coin:jupiter", 0.00002),
        // Bybit's second JUP market is shallower: it doesn't count.
        at("bybit", "coin:jupiter", 0.0005, { openInterestUsd: 10 }),
        at("hyperliquid", "coin:jupiter", 0.00003),
        at("aster", "coin:jupiter", 0.00004),
        // Left out: a Solana venue, a low-precision venue, a low-precision market.
        at("bulk", "coin:jupiter", 0.001),
        at("lighter", "coin:jupiter", 0.001),
      ],
      venues
    );
    // 8.76%, 17.52%, 26.28%, 35.04% → (17.52 + 26.28) ÷ 2 = 21.9%.
    expect(medians["coin:jupiter"]).toEqual({ medianApr: expect.closeTo(0.219, 12), venues: 4 });
  });

  it(`needs at least ${BENCHMARK_MIN_VENUES} venues`, () => {
    const two = [at("binance_futures", "coin:solana", 0.00001), at("bybit", "coin:solana", 0.00002), at("aster", "coin:solana", 0.00003, { lowPrecision: true })];
    expect(marketMedians(two, venues)["coin:solana"]).toBeUndefined();
    const three = [...two.slice(0, 2), at("hyperliquid", "coin:solana", -0.00002)];
    expect(marketMedians(three, venues)["coin:solana"]).toEqual({ medianApr: expect.closeTo(0.0876, 12), venues: 3 });
  });

  it("treats an exact 0 as no reading, so venues that don't publish funding can't pull the median to 0", () => {
    // SOL on 10 Dec 2026, simplified: rates split between payers and receivers, with dYdX and Bitfinex reporting 0.
    const sol = (venue: string, hourlyRate: number) => at(venue, "coin:solana", hourlyRate);
    const split = [
      sol("bybit", -0.00001),
      sol("hyperliquid", -0.00001),
      sol("dydx", 0),
      sol("bitfinex", 0),
      sol("binance_futures", 0.00001),
      sol("aster", 0.00001),
    ];
    const allVenues = [...venues, { id: "dydx", type: "dex", status: "ranked" }, { id: "bitfinex", type: "cex", status: "ranked" }];
    const medians = marketMedians(split, allVenues);
    expect(medians["coin:solana"].venues).toBe(4);
    expect(medians["coin:solana"].medianApr).toBeCloseTo(0, 12); // (−8.76% + 8.76%) ÷ 2 from real readings only
    // One more real payer moves the median off zero; the zeros never count.
    const more = marketMedians([...split, sol("okex_swap", 0.000002)], [...allVenues, { id: "okex_swap", type: "cex", status: "ranked" }]);
    expect(more["coin:solana"]).toEqual({ medianApr: 0.000002 * 8_760, venues: 5 });
    // A venue whose deepest market reads 0 still counts at its next market with a reading.
    const deeper = marketMedians([...split, at("dydx", "coin:solana", 0.00002, { openInterestUsd: 10 })], allVenues);
    expect(deeper["coin:solana"].venues).toBe(5);
  });
});

