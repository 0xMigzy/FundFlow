import { describe, expect, it } from "vitest";
import flatState from "./__fixtures__/hedge/phoenix-trader-state-flat.json";
import traderState from "./__fixtures__/hedge/phoenix-trader-state-hedged.json";
import type { HedgeClose, HedgeOpen } from "./hedge-records";
import { buildPortfolio, idleMarginUnits, phoenixShort, type PortfolioInput } from "./portfolio";

// Recorded 9 Dec 2026, 14:25 UTC: the first live hedge's Phoenix trader state
// (0.16 SOL short at $61.95, liquidation $183.27, $20.00613 portfolio value).
const WALLET = "7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const NOW = 1_796_827_500; // 14:45 UTC, 15 minutes to the next settlement

const open: HedgeOpen = {
  signature: "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U",
  wallet: WALLET,
  symbol: "SOL",
  state: "open",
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
  shortSignature: "SHORT",
};

const input = (overrides: Partial<PortfolioInput> = {}): PortfolioInput => ({
  open: [open],
  spotOnly: [],
  closing: [],
  closed: [],
  closes: [],
  traderState,
  lotDecimals: { SOL: 2 },
  markPrices: { SOL: 61.89 },
  spotPrices: { [SOL_MINT]: 62 },
  maintenanceFractions: { SOL: 0.02 },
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
    // $183.27 is 196% above the $61.89 mark
    expect(card.liquidationRise).toBeCloseTo(1.96122, 5);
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
    const later: HedgeOpen = { ...open, signature: "LATER", shortSignature: "LATER-SHORT", openedAt: open.openedAt + 60 };
    expect(buildPortfolio(input()).cards[0]).toMatchObject({ openSignatures: [open.signature], shortSignatures: ["SHORT"], capitalUsd: 20 });
    expect(buildPortfolio(input({ open: [later, open] })).cards[0]).toMatchObject({
      hedges: 2,
      openSignatures: [open.signature, "LATER"],
      shortSignatures: ["SHORT", "LATER-SHORT"],
    });
  });

  it("reads the leverage from the position: the short's notional at entry over the margin it reserves", () => {
    // 0.16 SOL × $61.95 on $10
    expect(buildPortfolio(input()).cards[0].leverage).toBeCloseTo(0.9912, 12);
    // The same short on $3.304 of margin: 3×
    const threeX = buildPortfolio(input({ open: [{ ...open, marginUnits: "3304000" }] })).cards[0];
    expect(threeX.leverage).toBeCloseTo(3, 12);
    expect(threeX.capitalUsd).toBeCloseTo(13.304, 9);
  });

  it("works out the liquidation price from the hedge's leverage when Phoenix reports none", () => {
    const unreported = structuredClone(traderState) as { snapshot: { subaccounts: { margin: { positions: Record<string, object> } }[] } };
    unreported.snapshot.subaccounts[0].margin.positions = {};
    const [card] = buildPortfolio(input({ open: [{ ...open, marginUnits: "3304000" }], traderState: unreported })).cards;
    // 3× with 2% maintenance: $61.95 × (1 + 1/3) ÷ 1.02
    expect(card.short?.liquidationUsd).toBeCloseTo((61.95 * (4 / 3)) / 1.02, 9);
    expect(card.liquidationRise).toBeCloseTo((61.95 * (4 / 3)) / 1.02 / 61.89 - 1, 9);
    // Without Phoenix's maintenance either, there's nothing to show.
    expect(buildPortfolio(input({ traderState: unreported, maintenanceFractions: {} })).cards[0]).toMatchObject({ liquidationRise: null, short: { liquidationUsd: null } });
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
      spotSignature: "SALE",
    };
    const view = buildPortfolio(
      input({
        open: [],
        closed: [{ ...open, state: "closed", closeSignature: "CLOSE" }],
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
    expect(view.history.find((h) => h.kind === "closed")).toMatchObject({ fundingUsd: 0.0123, spotSignature: "SALE" });
    expect(view.history.find((h) => h.kind === "opened")).toMatchObject({ shortSignature: "SHORT" });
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
      shortExitUsd: 60, feesUsd: 0.01, networkFeeLamports: 5_000, realisedFundingUsd: 5, spotSignature: "OLD-CLOSE",
    };
    const view = buildPortfolio(
      input({ traderState: paid, now, closed: [{ ...open, signature: "OLD", state: "closed", openedAt: open.openedAt - 9_999, closeSignature: "OLD-CLOSE" }], closes: [close] })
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

describe("buildPortfolio, spot without a short", () => {
  // Step 1 landed, step 2 didn't: 0.1615 SOL bought, nothing shorted. The flat
  // Phoenix account holds 10.087506 USDC, all of it withdrawable.
  const bought: HedgeOpen = { ...open, state: "spotOnly", marginUnits: "0", shortSize: "0", shortEntryUsd: 0, shortSignature: null };
  const flat = (overrides: Partial<PortfolioInput>) => input({ open: [], traderState: flatState, ...overrides });

  it("shows spot bought without its short as unhedged, at its live price, and counts it in equity", () => {
    const view = buildPortfolio(flat({ spotOnly: [bought, { ...bought, signature: "AGAIN", spotUnits: "100000000" }] }));
    expect(view.cards).toEqual([]);
    expect(view.unhedged).toEqual([
      { symbol: "SOL", state: "spotOnly", spotUnits: "261500645", spotDecimals: 9, spotMint: SOL_MINT, valueUsd: expect.closeTo(0.261500645 * 62, 9) },
    ]);
    // Spot $16.213 + Phoenix $10.087506
    expect(view.equityUsd).toBeCloseTo(0.261500645 * 62 + 10.087506, 9);
    expect(view.inHedgesUsd).toBe(0);
    expect(view.history.filter((h) => h.kind === "opened")).toEqual([
      expect.objectContaining({ signature: open.signature, shortSignature: null, shortSize: 0 }),
      expect.objectContaining({ signature: "AGAIN", shortSignature: null }),
    ]);
  });

  it("shows spot kept after the short closed apart from spot waiting for its short", () => {
    const view = buildPortfolio(flat({ spotOnly: [bought], closing: [{ ...open, signature: "KEPT", state: "closing" }] }));
    expect(view.unhedged.map((u) => [u.symbol, u.state, u.spotUnits])).toEqual([
      ["SOL", "spotOnly", "161500645"],
      ["SOL", "closing", "161500645"],
    ]);
  });

  it("leaves equity unknown without the unhedged spot's price", () => {
    const view = buildPortfolio(flat({ spotOnly: [bought], spotPrices: {} }));
    expect(view.unhedged[0].valueUsd).toBeNull();
    expect(view.equityUsd).toBeNull();
  });

  it("lists a sale back to USDC apart from closes", () => {
    const sale: HedgeClose = {
      signature: "SALE", wallet: WALLET, symbol: "SOL", closedAt: NOW, spotUnits: "161500645", spotProceedsUnits: "9950000",
      withdrawnUnits: "0", shortSize: "0", shortExitUsd: 0, feesUsd: 0.0003, networkFeeLamports: 5_000, realisedFundingUsd: 0, spotSignature: "SALE",
    };
    const view = buildPortfolio(flat({ closed: [{ ...bought, state: "soldBack", closeSignature: "SALE" }], closes: [sale] }));
    expect(view.unhedged).toEqual([]);
    expect(view.history[0]).toEqual({
      kind: "soldBack",
      time: NOW,
      symbol: "SOL",
      amountUsd: 9.95,
      signature: "SALE",
      source: "FundFlow",
      spotToken: "SOL",
      spotUnits: 0.161500645,
      feesUsd: 0.0003,
    });
  });
});

describe("idle margin", () => {
  it("is Phoenix's USDC the open hedges don't reserve, never more than Phoenix lets you withdraw", () => {
    // Hedged account: $19.99653 collateral, $19.607154 withdrawable (Phoenix keeps only its own 25× margin).
    // The 1× hedge reserves $10: $9.99653 is idle, not the $19.61 Phoenix would allow.
    expect(idleMarginUnits(traderState, [open])).toBe(9_996_530n);
    expect(buildPortfolio(input()).idleMarginUsd).toBeCloseTo(9.99653, 9);
    // Nothing reserved: capped at Phoenix's withdrawable.
    expect(idleMarginUnits(traderState, [])).toBe(19_607_154n);
    // Reserved beyond the collateral (the short lost money): none.
    expect(idleMarginUnits(traderState, [{ marginUnits: "25000000" }])).toBe(0n);
  });

  it("is all of a flat account's withdrawable USDC, none without a Phoenix account, unknown when Phoenix doesn't report it", () => {
    expect(buildPortfolio(input({ open: [], traderState: flatState })).idleMarginUsd).toBeCloseTo(10.087506, 9);
    expect(idleMarginUnits(null, [])).toBe(0n);
    expect(idleMarginUnits({ snapshot: { capabilities: {} } }, [])).toBe(0n);
    const unreported = structuredClone(flatState) as { snapshot: { subaccounts: { margin: Record<string, unknown> }[] } };
    delete unreported.snapshot.subaccounts[0].margin.withdrawableQuoteCollateral;
    expect(idleMarginUnits(unreported, [])).toBeNull();
    expect(buildPortfolio(input({ open: [], traderState: unreported })).idleMarginUsd).toBeNull();
  });
});

describe("phoenixShort", () => {
  // Recorded 9 Dec 2026 after the hedge closed: Phoenix leaves `positions` out of a flat subaccount.
  it("reads a flat Phoenix account as no short, not an error", () => {
    expect(phoenixShort(flatState, "SOL", 2)).toBeNull();
  });
});
