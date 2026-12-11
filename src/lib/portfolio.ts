// Portfolio: each market's one-click hedges paired with the wallet's Phoenix
// short, plus totals, history and the equity series. Pure: the inputs are
// Turso's hedge records and live Phoenix, Jupiter and CoinGecko data.
import { z } from "zod";

import { MAX_MARGIN_PEG_GAP, marginKind } from "@/lib/efficient-option";
import type { HedgeMargin } from "@/lib/efficient-hedge-config";
import type { ClosedHedge, HedgeClose, HedgeOpen } from "@/lib/hedge-records";
import type { HedgeKind } from "@/lib/hedge-row";
import {
  hedgedCapitalUsd,
  liquidationPriceUsd,
  liquidationRise,
  pegGap,
  positionLeverage,
  remainingBreakEvenDays,
  returnOnCapitalSoFar,
  secondsToNextHour,
  stakingEarnedUsd,
  sumTokenUnits,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";

const QUOTE_LOTS_PER_USDC = 1_000_000;
const USDC_DECIMALS = 6;
const DAY = 86_400;

export type PortfolioInput = {
  open: HedgeOpen[];
  closed: ClosedHedge[];
  closes: HedgeClose[];
  /** Phoenix GET /v1/trader/state/{authority}; null when the wallet has no Phoenix account. */
  traderState: unknown;
  /** By upper-case Phoenix symbol. */
  lotDecimals: Record<string, number>;
  markPrices: Record<string, number>;
  /** Spot token prices in dollars, by mint. */
  spotPrices: Record<string, number>;
  /** Underlying per margin token now, from its stake pool, by token symbol (staked hedges). */
  stakeRates: Record<string, number>;
  /** CoinGecko prices of each margin token and its underlying, by token symbol (left out for SOL itself, or when CoinGecko has none). */
  pegPrices: Record<string, { tokenUsd: number; underlyingUsd: number }>;
  /** Phoenix's haircut on each margin token, bps, by token symbol (from its live collateral registry; left out when it didn't answer). */
  marginDiscountsBps: Record<string, number>;
  /** Phoenix's maintenance margin as a share of the position, by upper-case symbol: works out a liquidation price when Phoenix reports none. */
  maintenanceFractions: Record<string, number>;
  /** Phoenix funding per hour (fraction; positive pays shorts), by upper-case symbol. */
  hourlyRates: Record<string, number>;
  /** Phoenix GET /v1/trader/{authority}/funding-history. */
  fundingEvents: unknown;
  snapshots: { takenAt: number; equityUsd: number }[];
  /** Unix seconds. */
  now: number;
};

export type HedgeCard = {
  symbol: string;
  /** "usdc" for a standard hedge; else the margin token, whose spot leg is that token held as Phoenix margin. */
  margin: HedgeMargin;
  kind: HedgeKind;
  /** The opening transactions, oldest first. */
  openSignatures: string[];
  spotMint: string;
  hedges: number;
  openedAt: number;
  /** A margin token hedge's `units` are the token still on Phoenix. */
  spot: { units: number; costUsd: number; priceUsd: number | null; valueUsd: number | null; pnlUsd: number | null };
  /** Staked hedges: what the margin token earned in staking since it was bought, apart from funding; null otherwise or when unknown. */
  stakingUsd: number | null;
  /** Margin token vs its underlying (× stake-pool rate for staked tokens), via CoinGecko; null for USDC and SOL margin or without prices. */
  peg: { tokenUsd: number; underlyingUsd: number; exchangeRate: number; gap: number; flagged: boolean } | null;
  short: {
    size: number;
    entryUsd: number;
    markUsd: number | null;
    pnlUsd: number | null;
    fundingUsd: number;
    /** Phoenix's liquidation price for the account, else the hedge's own (math.ts liquidationPriceUsd); null when neither is known. */
    liquidationUsd: number | null;
    riskState: string | null;
  } | null;
  /** USDC put on Phoenix: the margin of a standard hedge, the top-up of an efficient one. */
  marginUsd: number;
  /** Spot cost plus USDC margin. */
  capitalUsd: number;
  /** The short's notional at entry ÷ the margin the hedge put up (math.ts positionLeverage); null without Phoenix's haircut for the margin token. */
  leverage: number | null;
  feesUsd: number;
  /** Funding + staking − fees over capital, yearly; null before a full day. */
  returnOnCapital: number | null;
  netPnlUsd: number | null;
  netDeltaUnits: number;
  netDeltaUsd: number | null;
  /** How far the price must rise from the mark to reach the liquidation price (0.18 = 18%). */
  liquidationRise: number | null;
  breakEvenDays: number | null;
  nextPaymentUsd: number | null;
  nextPaymentInSeconds: number;
};

/** `spotToken`: what the hedge bought or sold on Jupiter (the market's token, or an efficient hedge's margin token). */
export type HistoryRow =
  | {
      kind: "opened";
      time: number;
      symbol: string;
      amountUsd: number;
      signature: string;
      source: "FundFlow";
      spotToken: string;
      spotUnits: number;
      shortSize: number;
      priceUsd: number;
      feesUsd: number;
    }
  | {
      kind: "closed";
      time: number;
      symbol: string;
      amountUsd: number;
      signature: string;
      source: "FundFlow";
      spotToken: string;
      spotUnits: number;
      shortSize: number;
      priceUsd: number;
      feesUsd: number;
      fundingUsd: number | null;
    }
  | { kind: "funding"; time: number; symbol: string; amountUsd: number; signature: null; source: "Phoenix"; side: string };

export type PortfolioView = {
  equityUsd: number | null;
  /** Capital in open hedges: spot cost plus USDC margin. */
  inHedgesUsd: number;
  /** Funding received by open hedges: the same basis as `returnOnCapital`. Closed hedges' realised funding stays in `history`. */
  fundingEarnedUsd: number;
  /** Open staked hedges' staking; null when one of them can't be valued. */
  stakingEarnedUsd: number | null;
  /** Open hedges' funding + staking − fees over their capital, yearly; null before a full day. */
  returnOnCapital: number | null;
  cards: HedgeCard[];
  history: HistoryRow[];
  series: { takenAt: number; equityUsd: number }[];
  asOf: number;
};

const ui = z.object({ ui: z.string() });
const traderStateSchema = z.object({
  snapshot: z.object({
    // A wallet Phoenix never registered has no subaccounts.
    subaccounts: z.array(
      z.object({
        subaccountIndex: z.number(),
        // Phoenix leaves `positions` out once none is open.
        positions: z.array(
          z.object({
            symbol: z.string(),
            basePositionLots: z.string(),
            entryPriceUsd: z.string(),
            virtualQuotePositionLots: z.string(),
            unsettledFundingQuoteLots: z.string(),
            accumulatedFundingQuoteLots: z.string(),
          })
        ).default([]),
        margin: z.object({
          riskState: z.string(),
          portfolioValue: ui,
          positions: z.record(z.string(), z.object({ liquidationPrice: ui.nullable().optional() })),
        }),
        // Spot margin tokens (efficient hedges), raw units.
        spotCollaterals: z.array(z.object({ symbol: z.string(), balance: z.string() })).default([]),
      })
    ).default([]),
  }),
});
const fundingEventsSchema = z.object({
  events: z.array(z.object({ timestamp: z.string(), symbol: z.string(), fundingPayment: z.string(), positionSide: z.string() })),
});

type Account = z.infer<typeof traderStateSchema>["snapshot"]["subaccounts"][number];

/** Hedges trade on Phoenix's cross-margin subaccount 0. */
const crossAccount = (traderState: unknown): Account | undefined =>
  traderState ? traderStateSchema.parse(traderState).snapshot.subaccounts.find((s) => s.subaccountIndex === 0) : undefined;

/** The wallet's Phoenix short on `symbol`: size in base units, entry, and funding received so far (accumulated + unsettled). */
export function phoenixShort(
  traderState: unknown,
  symbol: string,
  lotDecimals: number
): { size: number; entryUsd: number; virtualQuoteUsd: number; fundingUsd: number } | null {
  return shortOf(crossAccount(traderState), symbol, lotDecimals);
}

function shortOf(account: Account | undefined, symbol: string, lotDecimals: number) {
  const position = account?.positions.find((p) => p.symbol.toUpperCase() === symbol.toUpperCase());
  const lots = position ? Number(position.basePositionLots) : 0;
  if (!position || lots >= 0) return null;
  return {
    size: -lots * 10 ** -lotDecimals,
    entryUsd: Number(position.entryPriceUsd),
    virtualQuoteUsd: Number(position.virtualQuotePositionLots) / QUOTE_LOTS_PER_USDC,
    // Trader's side: positive is funding received.
    fundingUsd: (Number(position.accumulatedFundingQuoteLots) + Number(position.unsettledFundingQuoteLots)) / QUOTE_LOTS_PER_USDC,
  };
}

const usdc = (raw: string) => sumTokenUnits([raw], USDC_DECIMALS);
const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);

export function buildPortfolio(input: PortfolioInput): PortfolioView {
  const account = crossAccount(input.traderState);
  const liquidationOf = (symbol: string) => {
    const entry = Object.entries(account?.margin.positions ?? {}).find(([s]) => s.toUpperCase() === symbol);
    const price = entry?.[1].liquidationPrice?.ui;
    return price === undefined ? null : Number(price);
  };

  const bySymbol = new Map<string, HedgeOpen[]>();
  for (const h of input.open) bySymbol.set(h.symbol, [...(bySymbol.get(h.symbol) ?? []), h]);

  const cards: HedgeCard[] = [...bySymbol].map(([symbol, hedges]) => {
    // A market holds one kind of hedge at a time (POST /api/hedge refuses to mix them).
    const margin = hedges[0].margin;
    const efficient = margin !== "usdc";
    const kind = marginKind(margin);
    const recordedUnits = sum(hedges.map((h) => sumTokenUnits([h.spotUnits], h.spotDecimals)));
    // An efficient hedge's spot is what's still on Phoenix (less if Phoenix sold some in a liquidation).
    const onPhoenix = account?.spotCollaterals.find((c) => c.symbol === margin);
    const spotUnits = efficient && account ? Math.min(recordedUnits, onPhoenix ? sumTokenUnits([onPhoenix.balance], hedges[0].spotDecimals) : 0) : recordedUnits;
    const spotCostUsd = sum(hedges.map((h) => usdc(h.spotCostUnits)));
    const spotPrice = input.spotPrices[hedges[0].spotMint] ?? null;
    const spotValue = spotPrice === null ? null : valueUsd(spotUnits, spotPrice);
    const spotPnl = spotValue === null ? null : spotValue - spotCostUsd;
    const feesUsd = sum(hedges.map((h) => h.feesUsd));
    const hedgedShort = sum(hedges.map((h) => Number(h.shortSize)));
    const mark = input.markPrices[symbol] ?? null;
    const rate = input.hourlyRates[symbol];
    const stakeRate = kind === "staked" ? input.stakeRates[margin] : undefined;
    const pegPrices = efficient ? input.pegPrices[margin] : undefined;
    const pegRate = kind === "staked" ? stakeRate : 1;
    const waitSeconds = secondsToNextHour(input.now);
    const marginUsd = sum(hedges.map((h) => usdc(h.marginUnits)));
    const discountBps = efficient ? input.marginDiscountsBps[margin] : undefined;
    // The margin the hedge put up, as opened: an efficient hedge's token counts at what it cost.
    const leverage =
      efficient && discountBps === undefined
        ? null
        : positionLeverage({
            notionalUsd: sum(hedges.map((h) => Number(h.shortSize) * h.shortEntryUsd)),
            usdcMarginUsd: marginUsd,
            token: discountBps === undefined ? null : { valueUsd: spotCostUsd, discountBps },
          });
    const maintenance = input.maintenanceFractions[symbol];

    const position = shortOf(account, symbol, input.lotDecimals[symbol] ?? 0);
    const short: HedgeCard["short"] = position && {
      size: position.size,
      entryUsd: position.entryUsd,
      markUsd: mark,
      // Phoenix: virtual quote position + base position × mark.
      pnlUsd: mark === null ? null : position.virtualQuoteUsd - position.size * mark,
      // FundFlow's hedges may be part of a bigger position: count their share of its funding.
      fundingUsd: position.fundingUsd * Math.min(1, hedgedShort / position.size),
      // Phoenix's figure covers the whole account; without one, the hedge's own from its leverage.
      liquidationUsd:
        liquidationOf(symbol) ??
        (leverage === null || maintenance === undefined
          ? null
          : liquidationPriceUsd({
              margin: discountBps === undefined ? "usdc" : { discountBps, exchangeRate: stakeRate ?? 1 },
              entryPriceUsd: position.entryUsd,
              leverage,
              maintenanceFraction: maintenance,
            })),
      riskState: account?.margin.riskState ?? null,
    };

    const shortSize = short?.size ?? 0;
    const nextPayment = rate === undefined || mark === null || !short ? null : rate * valueUsd(shortSize, mark);
    const daily = nextPayment === null ? null : nextPayment * 24;
    // An efficient hedge's exposure is the margin token in the underlying it stakes: units × stake-pool rate.
    const netDeltaUnits = unhedgedUnits(stakeRate === undefined ? spotUnits : spotUnits * stakeRate, shortSize);
    const deltaPrice = efficient ? mark : spotPrice;
    const capitalUsd = hedgedCapitalUsd([{ spotCostUsd, marginUsd }]);
    const openedAt = Math.min(...hedges.map((h) => h.openedAt));
    const stakingUsd =
      stakeRate === undefined || mark === null
        ? null
        : sum(hedges.map((h) => (h.stakeRate === null ? 0 : stakingEarnedUsd(sumTokenUnits([h.spotUnits], h.spotDecimals), stakeRate, h.stakeRate, mark))));
    const gap = pegPrices && pegRate !== undefined ? pegGap(pegPrices.tokenUsd, pegPrices.underlyingUsd, pegRate) : null;
    return {
      symbol,
      margin,
      kind,
      openSignatures: [...hedges].sort((a, b) => a.openedAt - b.openedAt).map((h) => h.signature),
      spotMint: hedges[0].spotMint,
      hedges: hedges.length,
      openedAt,
      spot: { units: spotUnits, costUsd: spotCostUsd, priceUsd: spotPrice, valueUsd: spotValue, pnlUsd: spotPnl },
      stakingUsd,
      peg:
        pegPrices && pegRate !== undefined && gap !== null
          ? { ...pegPrices, exchangeRate: pegRate, gap, flagged: Math.abs(gap) > MAX_MARGIN_PEG_GAP }
          : null,
      short,
      marginUsd,
      capitalUsd,
      leverage,
      feesUsd,
      returnOnCapital: returnOnCapitalSoFar({
        fundingUsd: short?.fundingUsd ?? 0,
        stakingUsd: stakingUsd ?? 0,
        feesUsd,
        capitalUsd,
        holdDays: (input.now - openedAt) / DAY,
      }),
      netPnlUsd: spotPnl === null || !short || short.pnlUsd === null ? null : spotPnl + short.pnlUsd + short.fundingUsd - feesUsd,
      netDeltaUnits,
      netDeltaUsd: deltaPrice === null ? null : valueUsd(netDeltaUnits, deltaPrice),
      liquidationRise: short?.liquidationUsd != null && mark !== null ? liquidationRise(short.liquidationUsd, mark) : null,
      breakEvenDays: daily === null ? null : remainingBreakEvenDays({ feesUsd, earnedUsd: short?.fundingUsd ?? 0, dailyUsd: daily }),
      nextPaymentUsd: nextPayment,
      nextPaymentInSeconds: waitSeconds,
    };
  });

  // Phoenix's portfolio value already counts spot margin tokens at full value: only wallet-held spot adds to it.
  const spotValues = cards.filter((c) => c.margin === "usdc").map((c) => c.spot.valueUsd);
  const phoenixValue = account ? Number(account.margin.portfolioValue.ui) : 0;
  const equityUsd = spotValues.some((v) => v === null) ? null : sum(spotValues.map(Number)) + phoenixValue;

  const firstOpen = cards.length ? Math.min(...cards.map((c) => c.openedAt)) : input.now;
  const openFunding = sum(cards.map((c) => c.short?.fundingUsd ?? 0));
  const stakingValues = cards.filter((c) => c.kind === "staked").map((c) => c.stakingUsd);
  const stakingTotal = stakingValues.some((v) => v === null) ? null : sum(stakingValues.map(Number));
  const inHedgesUsd = hedgedCapitalUsd(cards.map((c) => ({ spotCostUsd: c.spot.costUsd, marginUsd: c.marginUsd })));

  const opens = [...input.open, ...input.closed];
  const history: HistoryRow[] = [
    ...opens.map((h): HistoryRow => ({
      kind: "opened",
      time: h.openedAt,
      symbol: h.symbol,
      amountUsd: usdc(h.spotCostUnits),
      signature: h.signature,
      source: "FundFlow",
      spotToken: h.margin === "usdc" ? h.symbol : h.margin,
      spotUnits: sumTokenUnits([h.spotUnits], h.spotDecimals),
      shortSize: Number(h.shortSize),
      priceUsd: h.shortEntryUsd,
      feesUsd: h.feesUsd,
    })),
    ...input.closes.map((c): HistoryRow => {
      const opened = input.closed.find((h) => h.closeSignature === c.signature) ?? opens.find((h) => h.symbol === c.symbol);
      return {
        kind: "closed",
        time: c.closedAt,
        symbol: c.symbol,
        amountUsd: usdc(c.spotProceedsUnits) + usdc(c.withdrawnUnits),
        signature: c.signature,
        source: "FundFlow",
        spotToken: opened && opened.margin !== "usdc" ? opened.margin : c.symbol,
        spotUnits: sumTokenUnits([c.spotUnits], opened?.spotDecimals ?? 0),
        shortSize: Number(c.shortSize),
        priceUsd: c.shortExitUsd,
        feesUsd: c.feesUsd,
        fundingUsd: c.realisedFundingUsd,
      };
    }),
    ...fundingEventsSchema.parse(input.fundingEvents).events.map((e): HistoryRow => ({
      kind: "funding",
      time: Date.parse(e.timestamp) / 1000,
      symbol: e.symbol.toUpperCase(),
      amountUsd: Number(e.fundingPayment),
      signature: null,
      source: "Phoenix",
      side: e.positionSide,
    })),
  ].sort((a, b) => b.time - a.time);

  return {
    equityUsd,
    inHedgesUsd,
    fundingEarnedUsd: openFunding,
    stakingEarnedUsd: stakingTotal,
    returnOnCapital: returnOnCapitalSoFar({
      fundingUsd: openFunding,
      stakingUsd: stakingTotal ?? 0,
      feesUsd: sum(cards.map((c) => c.feesUsd)),
      capitalUsd: inHedgesUsd,
      holdDays: (input.now - firstOpen) / DAY,
    }),
    cards,
    history,
    series: equityUsd === null ? input.snapshots : [...input.snapshots, { takenAt: input.now, equityUsd }],
    asOf: input.now,
  };
}
