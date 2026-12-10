// Portfolio: each market's one-click hedges paired with the wallet's Phoenix
// short, plus totals, history and the equity series. Pure: the inputs are
// Turso's hedge records and live Phoenix, Jupiter and CoinGecko data.
import { z } from "zod";

import type { HedgeMargin } from "@/lib/efficient-hedge-config";
import type { ClosedHedge, HedgeClose, HedgeOpen } from "@/lib/hedge-records";
import {
  annualisedReturn,
  liquidationDistance,
  remainingBreakEvenDays,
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
  /** Underlying per margin token now, from its stake pool, by token symbol (efficient hedges). */
  stakeRates: Record<string, number>;
  /** Phoenix funding per hour (fraction; positive pays shorts), by upper-case symbol. */
  hourlyRates: Record<string, number>;
  cashUsd: number;
  /** Phoenix GET /v1/trader/{authority}/funding-history. */
  fundingEvents: unknown;
  snapshots: { takenAt: number; equityUsd: number }[];
  /** Unix seconds. */
  now: number;
};

export type HedgeCard = {
  symbol: string;
  /** "usdc" for a standard hedge; an efficient hedge's margin token, whose spot leg is that token held as Phoenix margin. */
  margin: HedgeMargin;
  spotMint: string;
  hedges: number;
  openedAt: number;
  /** An efficient hedge's `units` are the margin token still on Phoenix. */
  spot: { units: number; costUsd: number; priceUsd: number | null; valueUsd: number | null; pnlUsd: number | null };
  /** Efficient hedges: what the margin token earned in staking since it was bought, apart from funding; null otherwise or when unknown. */
  stakingUsd: number | null;
  short: {
    size: number;
    entryUsd: number;
    markUsd: number | null;
    pnlUsd: number | null;
    fundingUsd: number;
    liquidationUsd: number | null;
    riskState: string | null;
  } | null;
  marginUsd: number;
  feesUsd: number;
  netPnlUsd: number | null;
  netDeltaUnits: number;
  netDeltaUsd: number | null;
  liquidationDistance: number | null;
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
  cashUsd: number;
  fundingEarnedUsd: number;
  feesPaidUsd: number;
  realApr: number | null;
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
    const stakeRate = efficient ? input.stakeRates[margin] : undefined;
    const waitSeconds = secondsToNextHour(input.now);

    const position = shortOf(account, symbol, input.lotDecimals[symbol] ?? 0);
    const short: HedgeCard["short"] = position && {
      size: position.size,
      entryUsd: position.entryUsd,
      markUsd: mark,
      // Phoenix: virtual quote position + base position × mark.
      pnlUsd: mark === null ? null : position.virtualQuoteUsd - position.size * mark,
      // FundFlow's hedges may be part of a bigger position: count their share of its funding.
      fundingUsd: position.fundingUsd * Math.min(1, hedgedShort / position.size),
      liquidationUsd: liquidationOf(symbol),
      riskState: account?.margin.riskState ?? null,
    };

    const shortSize = short?.size ?? 0;
    const nextPayment = rate === undefined || mark === null || !short ? null : rate * valueUsd(shortSize, mark);
    const daily = nextPayment === null ? null : nextPayment * 24;
    // An efficient hedge's exposure is the margin token in the underlying it stakes: units × stake-pool rate.
    const netDeltaUnits = unhedgedUnits(stakeRate === undefined ? spotUnits : spotUnits * stakeRate, shortSize);
    const deltaPrice = efficient ? mark : spotPrice;
    return {
      symbol,
      margin,
      spotMint: hedges[0].spotMint,
      hedges: hedges.length,
      openedAt: Math.min(...hedges.map((h) => h.openedAt)),
      spot: { units: spotUnits, costUsd: spotCostUsd, priceUsd: spotPrice, valueUsd: spotValue, pnlUsd: spotPnl },
      stakingUsd:
        stakeRate === undefined || mark === null
          ? null
          : sum(hedges.map((h) => (h.stakeRate === null ? 0 : stakingEarnedUsd(sumTokenUnits([h.spotUnits], h.spotDecimals), stakeRate, h.stakeRate, mark)))),
      short,
      marginUsd: sum(hedges.map((h) => usdc(h.marginUnits))),
      feesUsd,
      netPnlUsd: spotPnl === null || !short || short.pnlUsd === null ? null : spotPnl + short.pnlUsd + short.fundingUsd - feesUsd,
      netDeltaUnits,
      netDeltaUsd: deltaPrice === null ? null : valueUsd(netDeltaUnits, deltaPrice),
      liquidationDistance: short?.liquidationUsd != null && mark !== null ? liquidationDistance(mark, short.liquidationUsd) : null,
      breakEvenDays: daily === null ? null : remainingBreakEvenDays({ feesUsd, earnedUsd: short?.fundingUsd ?? 0, dailyUsd: daily }),
      nextPaymentUsd: nextPayment,
      nextPaymentInSeconds: waitSeconds,
    };
  });

  // Phoenix's portfolio value already counts spot margin tokens at full value: only wallet-held spot adds to it.
  const spotValues = cards.filter((c) => c.margin === "usdc").map((c) => c.spot.valueUsd);
  const phoenixValue = account ? Number(account.margin.portfolioValue.ui) : 0;
  const equityUsd = spotValues.some((v) => v === null) ? null : sum(spotValues.map(Number)) + phoenixValue;

  const pnls = cards.map((c) => c.netPnlUsd);
  const capital = sum(cards.map((c) => c.spot.costUsd + c.marginUsd));
  const firstOpen = cards.length ? Math.min(...cards.map((c) => c.openedAt)) : input.now;
  const realApr = pnls.some((p) => p === null)
    ? null
    : annualisedReturn({ pnlUsd: sum(pnls.map(Number)), capitalUsd: capital, days: (input.now - firstOpen) / DAY });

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
    cashUsd: input.cashUsd,
    fundingEarnedUsd: sum(cards.map((c) => c.short?.fundingUsd ?? 0)) + sum(input.closes.map((c) => c.realisedFundingUsd ?? 0)),
    feesPaidUsd: sum(opens.map((h) => h.feesUsd)) + sum(input.closes.map((c) => c.feesUsd)),
    realApr,
    cards,
    history,
    series: equityUsd === null ? input.snapshots : [...input.snapshots, { takenAt: input.now, equityUsd }],
    asOf: input.now,
  };
}
