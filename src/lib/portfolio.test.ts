import { describe, expect, it } from "vitest";
import flatState from "./__fixtures__/hedge/phoenix-trader-state-flat.json";
import traderState from "./__fixtures__/hedge/phoenix-trader-state-hedged.json";
import type { HedgeClose, HedgeOpen } from "./hedge-records";
import { buildPortfolio, phoenixShort, type PortfolioInput } from "./portfolio";

// Recorded 9 Dec 2026, 14:25 UTC: the first live hedge's Phoenix trader state
// (0.16 SOL short at $61.95, liquidation $183.27, $20.00613 portfolio value).
const WALLET = "7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const NOW = 1_796_827_500; // 14:45 UTC, 15 minutes to the next settlement

const open: HedgeOpen = {
  signature: "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U",
  wallet: WALLET,
  symbol: "SOL",
  margin: "usdc",
  spotMint: SOL_MINT,
  spotDecimals: 9,
  spotUnits: "161500645",
  spotCostUnits: "10000000",
  marginUnits: "10000000",
  shortSize: "0.16",
  shortEntryUsd: 61.95,
  feesUsd: 0.00394,
  networkFeeLamports: 7_558,
  openedAt: 1_796_825_849,
  stakeRate: null,
};

const input = (overrides: Partial<PortfolioInput> = {}): PortfolioInput => ({
  open: [open],
  closed: [],
  closes: [],
  traderState,
  lotDecimals: { SOL: 2 },
  markPrices: { SOL: 61.89 },
  spotPrices: { [SOL_MINT]: 62 },
  stakeRates: {},
  // 0.0013% an hour
  hourlyRates: { SOL: 0.000013 },
  cashUsd: 6.334824,
  fundingEvents: { events: [] },
  snapshots: [],
  now: NOW,
  ...overrides,
});

describe("buildPortfolio", () => {
  it("pairs the Phoenix short with the hedge's spot leg", () => {
    const [card] = buildPortfolio(input()).cards;
    expect(card.symbol).toBe("SOL");
    expect(card.spot).toEqual({ units: 0.161500645, costUsd: 10, priceUsd: 62, valueUsd: expect.closeTo(10.01304, 5), pnlUsd: expect.closeTo(0.01304, 5) });
    expect(card.short).toEqual({
      size: 0.16,
      entryUsd: 61.95,
      markUsd: 61.89,
      // $9.912 virtual quote − 0.16 × $61.89, as Phoenix computes it
      pnlUsd: expect.closeTo(0.0096, 9),
      fundingUsd: 0,
      liquidationUsd: 183.27,
      riskState: "healthy",
    });
    expect(card.liquidationDistance).toBeCloseTo(1.96122, 5);
  });

  it("works out net PnL, net delta, the next payment and the break-even", () => {
    const [card] = buildPortfolio(input()).cards;
    // spot +0.01304 + short +0.0096 + funding 0 − fees 0.00394
    expect(card.netPnlUsd).toBeCloseTo(0.0187, 4);
    // 0.0015 SOL the 0.01-lot short leaves unhedged
    expect(card.netDeltaUnits).toBeCloseTo(0.001500645, 12);
    expect(card.netDeltaUsd).toBeCloseTo(0.09304, 5);
    // 0.0013% of 0.16 × $61.89 in 15 minutes
    expect(card.nextPaymentUsd).toBeCloseTo(0.000128731, 9);
    expect(card.nextPaymentInSeconds).toBe(900);
    // $0.00394 of fees at $0.00309 a day
    expect(card.breakEvenDays).toBeCloseTo(1.2753, 3);
  });

  it("totals equity, cash, funding, fees and the yearly return", () => {
    const view = buildPortfolio(input());
    // spot $10.01304 + Phoenix $20.00613
    expect(view.equityUsd).toBeCloseTo(30.01917, 5);
    expect(view.cashUsd).toBe(6.334824);
    expect(view.fundingEarnedUsd).toBe(0);
    expect(view.feesPaidUsd).toBeCloseTo(0.00394, 9);
    // Opened 28 minutes ago: too soon to annualise.
    expect(view.realApr).toBeNull();
    expect(buildPortfolio(input({ now: open.openedAt + 2 * 86_400 })).realApr).not.toBeNull();
  });

  it("counts Phoenix funding from the trader's side: accumulated plus unsettled", () => {
    const paid = structuredClone(traderState);
    paid.snapshot.subaccounts[0].positions[0].accumulatedFundingQuoteLots = "1200";
    paid.snapshot.subaccounts[0].positions[0].unsettledFundingQuoteLots = "300";
    const [card] = buildPortfolio(input({ traderState: paid })).cards;
    expect(card.short?.fundingUsd).toBeCloseTo(0.0015, 12);
  });

  it("still shows the spot leg when Phoenix has no matching short", () => {
    const [card] = buildPortfolio(input({ traderState: null })).cards;
    expect(card.short).toBeNull();
    expect(card.netPnlUsd).toBeNull();
    expect(card.netDeltaUnits).toBeCloseTo(0.161500645, 12);
  });

  it("lists opens, closes and Phoenix funding payments, newest first", () => {
    const close: HedgeClose = {
      signature: "CLOSE",
      wallet: WALLET,
      symbol: "SOL",
      closedAt: NOW + 7_200,
      spotUnits: "161500645",
      spotProceedsUnits: "10019070",
      withdrawnUnits: "9800000",
      shortSize: "0.16",
      shortExitUsd: 62.08,
      feesUsd: 0.004,
      networkFeeLamports: 9_100,
      realisedFundingUsd: 0.0123,
    };
    const view = buildPortfolio(
      input({
        open: [],
        closed: [{ ...open, closeSignature: "CLOSE" }],
        closes: [close],
        now: NOW + 7_300,
        fundingEvents: {
          events: [
            { timestamp: "2026-12-09T15:00:00Z", symbol: "SOL", subaccountIndex: 0, fundingPayment: "0.000128", fundingRatePercentage: "0.0013", positionSize: "0.16", positionSide: "short" },
          ],
        },
      })
    );
    expect(view.cards).toEqual([]);
    expect(view.history.map((h) => [h.kind, h.time, h.amountUsd, h.signature])).toEqual([
      ["closed", NOW + 7_200, expect.closeTo(19.81907, 5), "CLOSE"],
      ["funding", Date.UTC(2026, 11, 9, 15) / 1000, 0.000128, null],
      ["opened", open.openedAt, 10, open.signature],
    ]);
    expect(view.fundingEarnedUsd).toBeCloseTo(0.0123, 9);
    expect(view.feesPaidUsd).toBeCloseTo(0.00794, 9);
  });

  it("charts stored snapshots and ends the line at the current equity", () => {
    const view = buildPortfolio(input({ snapshots: [{ takenAt: NOW - 3_600, equityUsd: 30 }] }));
    expect(view.series).toEqual([
      { takenAt: NOW - 3_600, equityUsd: 30 },
      { takenAt: NOW, equityUsd: expect.closeTo(30.01917, 5) },
    ]);
  });
});

describe("buildPortfolio, efficient hedge", () => {
  // The same 0.16 SOL short, backed by 0.126885578 JitoSOL held on Phoenix as margin, bought at a stake-pool rate of 1.30.
  const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
  const efficient: HedgeOpen = { ...open, margin: "JitoSOL", spotMint: JITOSOL, spotUnits: "126885578", marginUnits: "2000000", stakeRate: 1.3 };
  const withJitoSol = (balance: string) => {
    const state = structuredClone(traderState);
    Object.assign(state.snapshot.subaccounts[0], { spotCollaterals: [{ assetIndex: 4294885475, symbol: "JitoSOL", balance, decimals: 9 }] });
    return state;
  };
  const efficientInput = (balance = "126885578") =>
    input({ open: [efficient], traderState: withJitoSol(balance), spotPrices: { [JITOSOL]: 81 }, stakeRates: { JitoSOL: 1.31 } });

  it("shows the JitoSOL on Phoenix as the spot leg, its staking apart from funding, and the delta in SOL", () => {
    const [card] = buildPortfolio(efficientInput()).cards;
    expect(card.margin).toBe("JitoSOL");
    expect(card.spot).toMatchObject({ units: 0.126885578, costUsd: 10, priceUsd: 81 });
    // 0.126885578 JitoSOL × (1.31 − 1.30) SOL × $61.89
    expect(card.stakingUsd).toBeCloseTo(0.0785295, 6);
    // 0.126885578 × 1.31 = 0.16622 SOL against the 0.16 short
    expect(card.netDeltaUnits).toBeCloseTo(0.0062201, 6);
    expect(card.netDeltaUsd).toBeCloseTo(0.0062201 * 61.89, 5);
    expect(card.marginUsd).toBe(2);
  });

  it("counts the JitoSOL once in equity: Phoenix's portfolio value already holds it", () => {
    expect(buildPortfolio(efficientInput()).equityUsd).toBeCloseTo(20.00613, 5);
  });

  it("shows only what Phoenix still holds after it sold some JitoSOL in a liquidation", () => {
    const [card] = buildPortfolio(efficientInput("100000000")).cards;
    expect(card.spot.units).toBe(0.1);
  });

  it("names the token traded on Jupiter in the history", () => {
    const view = buildPortfolio(efficientInput());
    expect(view.history).toMatchObject([{ kind: "opened", symbol: "SOL", spotToken: "JitoSOL", spotUnits: 0.126885578 }]);
    expect(buildPortfolio(input()).history).toMatchObject([{ kind: "opened", spotToken: "SOL" }]);
  });

  it("has no staking for a standard hedge", () => {
    expect(buildPortfolio(input()).cards[0].stakingUsd).toBeNull();
  });
});

describe("phoenixShort", () => {
  // Recorded 9 Dec 2026 after the hedge closed: Phoenix leaves `positions` out of a flat subaccount.
  it("reads a flat Phoenix account as no short, not an error", () => {
    expect(phoenixShort(flatState, "SOL", 2)).toBeNull();
  });
});
