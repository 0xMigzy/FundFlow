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
  pegPrices: {},
  marginDiscountsBps: {},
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
    expect(view.stakingEarnedUsd).toBe(0);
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
    expect(buildPortfolio(input()).cards[0]).toMatchObject({ kind: "standard", margin: "usdc", openSignatures: [open.signature], peg: null, capitalUsd: 20 });
    expect(buildPortfolio(input({ open: [later, open] })).cards[0]).toMatchObject({ hedges: 2, openSignatures: [open.signature, "LATER"] });
  });

  it("reads the leverage from the position: the short's notional at entry over the USDC put up", () => {
    // 0.16 SOL × $61.95 on $10
    expect(buildPortfolio(input()).cards[0].leverage).toBeCloseTo(0.9912, 12);
    // The same short on $1.9824 of USDC: 5×
    const fiveX = buildPortfolio(input({ open: [{ ...open, marginUnits: "1982400" }] })).cards[0];
    expect(fiveX.leverage).toBeCloseTo(5, 12);
    expect(fiveX.capitalUsd).toBeCloseTo(11.9824, 9);
  });

  it("works out the liquidation price from the hedge's leverage when Phoenix reports none", () => {
    const unreported = structuredClone(traderState) as { snapshot: { subaccounts: { margin: { positions: Record<string, object> } }[] } };
    unreported.snapshot.subaccounts[0].margin.positions = {};
    const [card] = buildPortfolio(input({ open: [{ ...open, marginUnits: "1982400" }], traderState: unreported })).cards;
    // 5× with 2% maintenance: $61.95 × (1 + 1/5) ÷ 1.02
    expect(card.short?.liquidationUsd).toBeCloseTo((61.95 * 1.2) / 1.02, 9);
    expect(card.liquidationRise).toBeCloseTo((61.95 * 1.2) / 1.02 / 61.89 - 1, 9);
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

  it("reads an efficient hedge's leverage with the JitoSOL at Phoenix's haircut", () => {
    // 0.16 SOL × $61.95 over $10 JitoSOL × 80% + $2 top-up
    expect(buildPortfolio({ ...efficientInput(), marginDiscountsBps: { JitoSOL: 2000 } }).cards[0].leverage).toBeCloseTo(0.9912, 12);
    // No top-up: the JitoSOL's $8 alone
    const noTopUp = buildPortfolio({ ...efficientInput(), open: [{ ...efficient, marginUnits: "0" }], marginDiscountsBps: { JitoSOL: 2000 } }).cards[0];
    expect(noTopUp.leverage).toBeCloseTo(1.239, 12);
    // Without Phoenix's registry the haircut is unknown.
    expect(buildPortfolio(efficientInput()).cards[0].leverage).toBeNull();
  });

  it("works out an efficient hedge's liquidation price with the margin token rising with the price", () => {
    const unreported = withJitoSol("126885578") as { snapshot: { subaccounts: { margin: { positions: Record<string, object> } }[] } };
    unreported.snapshot.subaccounts[0].margin.positions = {};
    const view = buildPortfolio({ ...efficientInput(), traderState: unreported, open: [{ ...efficient, marginUnits: "0" }], marginDiscountsBps: { JitoSOL: 2000 } });
    // At 1.239× the margin per $1 of short is 1 ÷ 1.239 = 80% JitoSOL credit + 0.71¢; the JitoSOL rises with the price,
    // so only the haircut and 2% maintenance count: $61.95 × (1 + 0.0071) ÷ (20% + 2%)
    expect(view.cards[0].short?.liquidationUsd).toBeCloseTo((61.95 * (1 + (8 / 9.912 - 0.8))) / 0.22, 9);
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

  it("labels a JitoSOL hedge staked and totals its staking", () => {
    const view = buildPortfolio(efficientInput());
    expect(view.cards[0].kind).toBe("staked");
    expect(view.stakingEarnedUsd).toBeCloseTo(0.0785295, 6);
    // $10 JitoSOL + $2 USDC top-up
    expect(view.inHedgesUsd).toBe(12);
  });

  it("checks the margin token's peg: CoinGecko price against the underlying × stake-pool rate", () => {
    const priced = (tokenUsd: number) => buildPortfolio({ ...efficientInput(), pegPrices: { JitoSOL: { tokenUsd, underlyingUsd: 62 } } }).cards[0].peg;
    // $81.20 ÷ ($62 × 1.31) − 1 = −0.03%
    expect(priced(81.2)).toEqual({ tokenUsd: 81.2, underlyingUsd: 62, exchangeRate: 1.31, gap: expect.closeTo(81.2 / 81.22 - 1, 12), flagged: false });
    // $80 is 1.5% under: past the 0.5% limit
    expect(priced(80)?.flagged).toBe(true);
    expect(buildPortfolio(efficientInput()).cards[0].peg).toBeNull();
  });

  it("leaves staking and the peg out when the stake pool didn't answer", () => {
    const [card] = buildPortfolio({ ...efficientInput(), stakeRates: {}, pegPrices: { JitoSOL: { tokenUsd: 81, underlyingUsd: 62 } } }).cards;
    expect(card).toMatchObject({ kind: "staked", stakingUsd: null, peg: null });
  });

  it("labels a wrapped-token hedge efficient: no staking, peg at a rate of 1", () => {
    const CBBTC = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";
    const btc: HedgeOpen = { ...open, symbol: "BTC", margin: "cbBTC", spotMint: CBBTC, spotDecimals: 8, spotUnits: "11000", marginUnits: "500000", shortSize: "0.00011" };
    const view = buildPortfolio(
      input({ open: [btc], traderState: null, lotDecimals: { BTC: 5 }, markPrices: { BTC: 90_000 }, spotPrices: { [CBBTC]: 90_100 }, pegPrices: { cbBTC: { tokenUsd: 90_100, underlyingUsd: 90_000 } } })
    );
    expect(view.cards[0]).toMatchObject({ kind: "efficient", stakingUsd: null, peg: { exchangeRate: 1, gap: expect.closeTo(90_100 / 90_000 - 1, 12), flagged: false } });
    expect(view.stakingEarnedUsd).toBe(0);
  });
});

describe("phoenixShort", () => {
  // Recorded 9 Dec 2026 after the hedge closed: Phoenix leaves `positions` out of a flat subaccount.
  it("reads a flat Phoenix account as no short, not an error", () => {
    expect(phoenixShort(flatState, "SOL", 2)).toBeNull();
  });
});
