import { describe, expect, it } from "vitest";

import { compareHedges, defaultMarginOption, efficientOption, marginExitThin, stakingYieldFromHistory } from "./efficient-option";
import type { MarginAsset } from "./phoenix-collateral";

const DAY = 86_400_000;
const jitoSol: MarginAsset = {
  symbol: "JitoSOL",
  mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  decimals: 9,
  isActive: true,
  perpSymbol: "SOL",
  discountBps: 2000,
  maxPerTraderUnits: BigInt(650e9),
  maxGlobalUnits: BigInt(16_000e9),
  currGlobalUnits: BigInt(409e9),
  oracle: { priceUsd: 78.655, stale: false },
};

describe("efficientOption", () => {
  it("reads haircut and global headroom live, and flags a peg over 0.5%", () => {
    const option = efficientOption(jitoSol, { exchangeRate: 1.315969, stakingYield: 0.06, tokenUsd: 78.63, underlyingUsd: 59.81, exitLiquidityUsd: 40_000_000 });
    expect(option).toMatchObject({ margin: "JitoSOL", discountBps: 2000, globalHeadroomUnits: "15591000000000", stakingYield: 0.06 });
    // 78.63 ÷ (59.81 × 1.315969) − 1 = −0.10%.
    expect(option?.peg).toEqual({ gap: expect.closeTo(-0.001, 3), flagged: false });
    const off = efficientOption(jitoSol, { exchangeRate: 1.315969, stakingYield: 0.06, tokenUsd: 78, underlyingUsd: 59.81, exitLiquidityUsd: null });
    expect(off?.peg?.flagged).toBe(true);
  });

  it("offers nothing for an inactive token or native SOL", () => {
    const none = { exchangeRate: null, stakingYield: null, tokenUsd: null, underlyingUsd: null, exitLiquidityUsd: null };
    expect(efficientOption({ ...jitoSol, isActive: false }, none)).toBeNull();
    expect(efficientOption({ ...jitoSol, mint: null }, none)).toBeNull();
  });
});

describe("defaultMarginOption", () => {
  it("picks the margin token with the higher 30-day staking yield", () => {
    const none = { exchangeRate: 1.3, tokenUsd: null, underlyingUsd: null, exitLiquidityUsd: null };
    const jito = efficientOption(jitoSol, { ...none, stakingYield: 0.061 })!;
    const hsol = efficientOption({ ...jitoSol, symbol: "hSOL", mint: "he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A" }, { ...none, stakingYield: 0.068 })!;
    expect(defaultMarginOption([jito, hsol])?.margin).toBe("hSOL");
    expect(defaultMarginOption([jito])?.margin).toBe("JitoSOL");
    expect(defaultMarginOption([])).toBeNull();
  });
});

describe("stakingYieldFromHistory", () => {
  it("annualises the token's price ratio to SOL from the first day to the last", () => {
    // 1.3100 → 1.3159 over 30 days.
    const sol: [number, number][] = [[0, 100], [30 * DAY, 60]];
    const lst: [number, number][] = [[0, 131], [30 * DAY, 78.954]];
    expect(stakingYieldFromHistory(lst, sol)).toBeCloseTo((1.3159 / 1.31 - 1) * (365 / 30), 9);
    expect(stakingYieldFromHistory(lst.slice(0, 1), sol)).toBeNull();
  });
});

describe("marginExitThin", () => {
  it("uses the spot check's limits: under $250k, or over 1% of the pools", () => {
    expect(marginExitThin(240_000, 100)).toBe(true);
    expect(marginExitThin(40_000_000, 1_000)).toBe(false);
    expect(marginExitThin(400_000, 5_000)).toBe(true);
  });
});

describe("compareHedges", () => {
  it("puts standard and efficient side by side on capital, staking, fees and return on capital", () => {
    // $1,000 at 0.006%/h for 7 days = $10.08 of funding; 43 bps = $4.30 of fees; 6% staking = $1.15.
    const { standard, efficient } = compareHedges({
      amountUsd: 1_000,
      hourlyRate: 0.00006,
      feesBps: 43,
      holdDays: 7,
      option: { discountBps: 2000, stakingYield: 0.06 },
    });
    expect(standard).toEqual({ capitalUsd: 2_000, fundingUsd: expect.closeTo(10.08, 9), stakingUsd: 0, feesUsd: expect.closeTo(4.3, 9), returnOnCapital: expect.closeTo(((10.08 - 4.3) / 2_000) * (365 / 7), 9) });
    const staking = (1_000 * 0.06 * 7) / 365;
    expect(efficient).toEqual({
      capitalUsd: 1_200,
      fundingUsd: expect.closeTo(10.08, 9),
      stakingUsd: expect.closeTo(staking, 9),
      feesUsd: expect.closeTo(4.3, 9),
      returnOnCapital: expect.closeTo(((10.08 + staking - 4.3) / 1_200) * (365 / 7), 9),
    });
  });

  it("earns no staking on a token that doesn't stake", () => {
    const { efficient } = compareHedges({ amountUsd: 10, hourlyRate: 0.00006, feesBps: 43, holdDays: 7, option: { discountBps: 2000, stakingYield: null } });
    expect(efficient.stakingUsd).toBe(0);
    expect(efficient.capitalUsd).toBe(12);
  });
});
