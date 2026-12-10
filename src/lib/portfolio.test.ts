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
};

const input = (overrides: Partial<PortfolioInput> = {}): PortfolioInput => ({
  open: [open],
  closed: [],
  closes: [],
  traderState,
  lotDecimals: { SOL: 2 },
  markPrices: { SOL: 61.89 },
  spotPrices: { [SOL_MINT]: 62 },
  // 0.0013% an hour
  hourlyRates: { SOL: 0.000013 },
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

  it("totals equity, capital in hedges, funding and return on capital", () => {
    const view = buildPortfolio(input());
    // spot $10.01304 + Phoenix $20.00613
    expect(view.equityUsd).toBeCloseTo(30.01917, 5);
    // $10 spot + $10 USDC margin
    expect(view.inHedgesUsd).toBe(20);
    expect(view.fundingEarnedUsd).toBe(0);
    // Opened 28 minutes ago: too soon to annualise.
    expect(view.returnOnCapital).toBeNull();
    const paid = structuredClone(traderState);
    paid.snapshot.subaccounts[0].positions[0].accumulatedFundingQuoteLots = "100000";
    const later = buildPortfolio(input({ traderState: paid, now: open.openedAt + 2 * 86_400 }));
    // ($0.10 funding − $0.00394 fees) ÷ $20 × 365 ÷ 2 days
    expect(later.returnOnCapital).toBeCloseTo(((0.1 - 0.00394) / 20) * (365 / 2), 9);
    expect(later.cards[0].returnOnCapital).toBeCloseTo(((0.1 - 0.00394) / 20) * (365 / 2), 9);
  });

  it("links the hedge's opening transactions and counts its capital", () => {
    const later: HedgeOpen = { ...open, signature: "LATER", openedAt: open.openedAt + 60 };
    expect(buildPortfolio(input()).cards[0]).toMatchObject({ openSignatures: [open.signature], capitalUsd: 20 });
    expect(buildPortfolio(input({ open: [later, open] })).cards[0]).toMatchObject({ hedges: 2, openSignatures: [open.signature, "LATER"] });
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
    // Closed hedges keep their realised funding in History; the totals cover open hedges only.
    expect(view.history.find((h) => h.kind === "closed")).toMatchObject({ fundingUsd: 0.0123 });
    expect(view.fundingEarnedUsd).toBe(0);
    expect(view.returnOnCapital).toBeNull();
    expect(view.inHedgesUsd).toBe(0);
  });

  it("totals funding and return on capital over open hedges only, on the same basis", () => {
    const paid = structuredClone(traderState);
    paid.snapshot.subaccounts[0].positions[0].accumulatedFundingQuoteLots = "100000";
    const now = open.openedAt + 2 * 86_400;
    const close: HedgeClose = {
      signature: "OLD-CLOSE", wallet: WALLET, symbol: "SOL", closedAt: open.openedAt - 100,
      spotUnits: "1", spotProceedsUnits: "5000000", withdrawnUnits: "5000000", shortSize: "0.1",
      shortExitUsd: 60, feesUsd: 0.01, networkFeeLamports: 5_000, realisedFundingUsd: 5,
    };
    const view = buildPortfolio(
      input({ traderState: paid, now, closed: [{ ...open, signature: "OLD", openedAt: open.openedAt - 9_999, closeSignature: "OLD-CLOSE" }], closes: [close] })
    );
    // $5 realised on the closed hedge is not in the totals.
    expect(view.fundingEarnedUsd).toBeCloseTo(0.1, 9);
    expect(view.returnOnCapital).toBeCloseTo(((view.fundingEarnedUsd - 0.00394) / view.inHedgesUsd) * (365 / 2), 9);
  });

  it("charts stored snapshots and ends the line at the current equity", () => {
    const view = buildPortfolio(input({ snapshots: [{ takenAt: NOW - 3_600, equityUsd: 30 }] }));
    expect(view.series).toEqual([
      { takenAt: NOW - 3_600, equityUsd: 30 },
      { takenAt: NOW, equityUsd: expect.closeTo(30.01917, 5) },
    ]);
  });
});

describe("phoenixShort", () => {
  // Recorded 9 Dec 2026 after the hedge closed: Phoenix leaves `positions` out of a flat subaccount.
  it("reads a flat Phoenix account as no short, not an error", () => {
    expect(phoenixShort(flatState, "SOL", 2)).toBeNull();
  });
});
