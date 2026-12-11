import { describe, expect, it } from "vitest";

import { checkFacts, failedChecks, hedgeChecks, lastingVerdict, NO_CHECK_INPUTS, type CheckInputs } from "./hedge-checks";

// A $1,000 hedge paying 0.001% an hour (8.76% APR, $0.24 a day).
const base = { apr: 0.0876, hourlyRate: 0.00001, amountUsd: 1_000, tokenised: false };
const inputs = (extra: Partial<CheckInputs>): CheckInputs => ({ ...NO_CHECK_INPUTS, ...extra });

describe("Will it last", () => {
  it("calls Phoenix's rate market-wide within ±50% of the median, Phoenix only above 2×", () => {
    expect(lastingVerdict(0.15, 0.1)).toBe("marketWide");
    expect(lastingVerdict(0.05, 0.1)).toBe("marketWide");
    expect(lastingVerdict(0.18, 0.1)).toBe("aboveMarket");
    expect(lastingVerdict(0.21, 0.1)).toBe("phoenixOnly");
    expect(lastingVerdict(0.04, 0.1)).toBe("belowMarket");
    // The market doesn't pay shorts: a paying Phoenix rate is its own.
    expect(lastingVerdict(0.1, -0.02)).toBe("phoenixOnly");
  });

  it("fails the grade only when the rate is Phoenix's alone, saying so via CoinGecko", () => {
    const only = hedgeChecks({ ...base, ...inputs({ median: { medianApr: 0.02, venues: 9 } }) });
    expect(only.lasting).toEqual({ verdict: "phoenixOnly", medianApr: 0.02, venues: 9 });
    expect(failedChecks(only)[0].reason).toBe("Phoenix only: pays over 2× the Market median 2.0% APR across 9 venues (via CoinGecko).");
    expect(failedChecks(hedgeChecks({ ...base, ...inputs({ median: { medianApr: 0.07, venues: 9 } }) }))).toEqual([]);
    expect(hedgeChecks({ ...base, ...NO_CHECK_INPUTS }).lasting).toBeNull();
  });
});

describe("Exit liquidity", () => {
  it("is thin under $250k in the top pools, or when the hedge is over 1% of it", () => {
    expect(hedgeChecks({ ...base, ...inputs({ liquidityUsd: 2_100_000 }) }).exitLiquidity).toEqual({ liquidityUsd: 2_100_000, share: expect.closeTo(1 / 2100, 12), thin: false });
    expect(hedgeChecks({ ...base, ...inputs({ liquidityUsd: 240_000 }) }).exitLiquidity?.thin).toBe(true);
    // $5,000 is 1.25% of $400k.
    const big = hedgeChecks({ ...base, amountUsd: 5_000, ...inputs({ liquidityUsd: 400_000 }) });
    expect(big.exitLiquidity?.thin).toBe(true);
    expect(failedChecks(big)[0].reason).toBe("Thin exit liquidity: the hedge is 1.3% of $400k in the top Solana pools (limit 1%) (via CoinGecko).");
  });
});

describe("Entry basis", () => {
  it("measures Phoenix's mark against CoinGecko's spot in days of funding", () => {
    // Mark $99.70, spot $100: −0.3% ≈ 12.5 days of $0.24-a-day funding.
    const c = hedgeChecks({ ...base, ...inputs({ markUsd: 99.7, spotUsd: 100 }) });
    expect(c.basis).toEqual({ basis: expect.closeTo(-0.003, 12), days: expect.closeTo(12.5, 9), flagged: true });
    expect(failedChecks(c)[0].reason).toBe("Entry basis −0.30% ≈ 12.5 days of funding: the short starts below spot (limit 2.0 days) (via CoinGecko).");
  });

  it("flags only a basis against the short that's worth over 2 days", () => {
    // Above spot, the gap is the short's to gain.
    expect(hedgeChecks({ ...base, ...inputs({ markUsd: 100.3, spotUsd: 100 }) }).basis?.flagged).toBe(false);
    // −0.04% ≈ 1.7 days.
    expect(hedgeChecks({ ...base, ...inputs({ markUsd: 99.96, spotUsd: 100 }) }).basis?.flagged).toBe(false);
  });
});

describe("Stock peg", () => {
  it("compares a tokenised stock with CoinGecko's price of the RWA, flagging over 1%", () => {
    const stock = { ...base, tokenised: true };
    expect(hedgeChecks({ ...stock, ...inputs({ spotUsd: 351.48, rwaUsd: 351.34 }) }).peg).toEqual({ gap: expect.closeTo(0.14 / 351.34, 12), flagged: false });
    expect(hedgeChecks({ ...stock, ...inputs({ spotUsd: 355.5, rwaUsd: 351.34 }) }).peg?.flagged).toBe(true);
    // Coins have no peg.
    expect(hedgeChecks({ ...base, ...inputs({ spotUsd: 355.5, rwaUsd: 351.34 }) }).peg).toBeNull();
  });
});

describe("checkFacts", () => {
  it("explains a grade in plain words", () => {
    const c = hedgeChecks({ ...base, tokenised: true, ...inputs({ median: { medianApr: 0.08, venues: 6 }, liquidityUsd: 2_100_000, markUsd: 351.6, spotUsd: 351.48, rwaUsd: 350.43 }) });
    expect(checkFacts(c, { paid: 6, days: 7 })).toEqual([
      "funding paid 6 of 7 days",
      "market-wide",
      "exit liquidity $2.1M",
      "entry basis +0.03%",
      "peg gap 0.3%",
    ]);
  });
});

describe("Margin token peg", () => {
  it("counts a margin token's peg as the hedge's peg check, against its own limit", () => {
    const off = hedgeChecks({ ...base, ...NO_CHECK_INPUTS, marginPeg: { symbol: "JitoSOL", limit: 0.005, gap: -0.008, flagged: true } });
    expect(off.peg).toEqual({ gap: -0.008, flagged: true, margin: { symbol: "JitoSOL", limit: 0.005 } });
    expect(failedChecks(off)).toEqual([{ check: "peg", reason: "Peg gap −0.80% between JitoSOL and its underlying (limit 0.5%) (via CoinGecko)." }]);
    const on = hedgeChecks({ ...base, ...NO_CHECK_INPUTS, marginPeg: { symbol: "cbBTC", limit: 0.005, gap: 0.001, flagged: false } });
    expect(failedChecks(on)).toEqual([]);
    expect(checkFacts(on, null)).toEqual(["peg gap 0.1%"]);
  });
});
