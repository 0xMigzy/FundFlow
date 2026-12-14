// Portfolio: each market's hedges paired with the wallet's Phoenix short,
// spot held without a short, idle Phoenix margin, totals, history and the
// equity series. Pure: the inputs are Turso's hedge records and live Phoenix,
// Jupiter and CoinGecko data.
import { z } from "zod";

import type { ClosedHedge, HedgeClose, HedgeOpen } from "@/lib/hedge-records";
import {
  hedgedCapitalUsd,
  liquidationPriceUsd,
  liquidationRise,
  positionLeverage,
  remainingBreakEvenDays,
  returnOnCapitalSoFar,
  secondsToNextHour,
  sumTokenUnits,
  totalNetPnlUsd,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";
import { USDC_DECIMALS } from "@/lib/wallet";

const QUOTE_LOTS_PER_USDC = 1_000_000;
const DAY = 86_400;

export type PortfolioInput = {
  open: HedgeOpen[];
  /** Bought, no short yet. */
  spotOnly: HedgeOpen[];
  /** Short bought back, spot not sold. */
  closing: HedgeOpen[];
  closed: ClosedHedge[];
  closes: HedgeClose[];
  /** Phoenix GET /v1/trader/state/{authority}; null when the wallet has no Phoenix account. */
  traderState: unknown;
  /** By upper-case Phoenix symbol. */
  lotDecimals: Record<string, number>;
  markPrices: Record<string, number>;
  /** Spot token prices in dollars, by mint. */
  spotPrices: Record<string, number>;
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
  /** Each hedge's step 1 (the Jupiter buy), oldest first. */
  openSignatures: string[];
  /** Each hedge's step 2 (the Phoenix short), in the same order. */
  shortSignatures: string[];
  spotMint: string;
  hedges: number;
  openedAt: number;
  spot: { units: number; costUsd: number; priceUsd: number | null; valueUsd: number | null; pnlUsd: number | null };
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
  /** USDC the shorts tie up on Phoenix: their notional at entry ÷ their leverage. */
  marginUsd: number;
  /** Spot cost plus margin. */
  capitalUsd: number;
  /** The shorts' notional at entry ÷ their margin (math.ts positionLeverage); null without margin. */
  leverage: number | null;
  feesUsd: number;
  /** Funding − fees over capital, yearly; null before a full day. */
  returnOnCapital: number | null;
  /** Both legs' price PnL: spot plus the short; null without a live price or a short. */
  pricePnlUsd: number | null;
  netPnlUsd: number | null;
  /** Net PnL over capital so far (pnlReturn), not annualised; null without net PnL. */
  netReturn: number | null;
  /** Since the first hedge opened. */
  heldSeconds: number;
  netDeltaUnits: number;
  netDeltaUsd: number | null;
  /** How far the price must rise from the mark to reach the liquidation price (0.18 = 18%). */
  liquidationRise: number | null;
  breakEvenDays: number | null;
  nextPaymentUsd: number | null;
  nextPaymentInSeconds: number;
};

/** Spot FundFlow bought that no short hedges: bought without its short yet (spotOnly), or kept after the short closed (closing). */
export type UnhedgedSpot = {
  symbol: string;
  state: "spotOnly" | "closing";
  /** Raw units. */
  spotUnits: string;
  spotDecimals: number;
  spotMint: string;
  /** At the live spot price; null without one. */
  valueUsd: number | null;
};

/**
 * One close: the hedges a buy-back (and its spot sale) closed together, or
 * spot sold back before any short opened (`soldBack`, no short leg).
 */
export type ClosedPosition = {
  symbol: string;
  status: "closed" | "soldBack";
  /** Close step 1: the short buy-back; for a sale back, the sale. */
  closeSignature: string;
  /** Close step 2: the spot sale; null when the sale back is the close itself. */
  spotSignature: string | null;
  openSignatures: string[];
  shortSignatures: string[];
  hedges: number;
  openedAt: number;
  closedAt: number;
  heldSeconds: number;
  spot: { units: number; costUsd: number; proceedsUsd: number; pnlUsd: number };
  /** Short entry (size-weighted) vs exit; null for a sale back. */
  short: { size: number; entryUsd: number; exitUsd: number; pnlUsd: number } | null;
  marginUsd: number;
  /** Spot cost plus margin. */
  capitalUsd: number;
  leverage: number | null;
  /** Funding Phoenix settled over the position's life; null until Phoenix has indexed the close. */
  fundingUsd: number | null;
  /** Opening and closing fees. */
  feesUsd: number;
  /** Spot PnL + perp PnL + funding − fees; without funding while it's pending (`fundingPending`). */
  netPnlUsd: number;
  fundingPending: boolean;
  /** Net PnL over capital, not annualised. */
  netReturn: number | null;
};

/** `spotToken`: what the hedge bought or sold on Jupiter (the market's token). */
export type HistoryRow =
  | {
      kind: "opened";
      time: number;
      symbol: string;
      amountUsd: number;
      /** Step 1: the Jupiter buy. */
      signature: string;
      /** Step 2: the Phoenix short; null while there is none. */
      shortSignature: string | null;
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
      /** Step 1: the short buy-back. */
      signature: string;
      /** Step 2: the spot sale; null until sold, or when kept. */
      spotSignature: string | null;
      source: "FundFlow";
      spotToken: string;
      spotUnits: number;
      shortSize: number;
      priceUsd: number;
      feesUsd: number;
      fundingUsd: number | null;
    }
  | {
      /** Spot sold back to USDC before any short opened. */
      kind: "soldBack";
      time: number;
      symbol: string;
      /** USDC received. */
      amountUsd: number;
      signature: string;
      source: "FundFlow";
      spotToken: string;
      spotUnits: number;
      feesUsd: number;
    }
  | { kind: "funding"; time: number; symbol: string; amountUsd: number; signature: null; source: "Phoenix"; side: string };

export type PortfolioView = {
  equityUsd: number | null;
  /** Capital in open hedges: spot cost plus margin. */
  inHedgesUsd: number;
  /** Funding received by open hedges: the same basis as `returnOnCapital`. */
  fundingEarnedUsd: number;
  /** Open hedges' funding plus closed positions' realised funding (pending ones not counted). */
  totalFundingUsd: number;
  /** Open hedges' funding − fees over their capital, yearly; null before a full day. */
  returnOnCapital: number | null;
  /** Open positions: both legs' price PnL + funding − fees; null when any is unknown. */
  unrealisedPnlUsd: number | null;
  /** Closed positions' net PnL; excludes funding still pending on `realisedPending` of them. */
  realisedPnlUsd: number;
  realisedPending: number;
  /** (Unrealised + realised) over the capital of every position, open and closed; null when unknown or without capital. */
  netReturn: number | null;
  cards: HedgeCard[];
  /** Newest close first. */
  closedPositions: ClosedPosition[];
  /** Spot held without a short, by market and state. */
  unhedged: UnhedgedSpot[];
  /** Phoenix USDC the open hedges don't need (idleMarginUnits) in dollars; null when Phoenix doesn't report it. */
  idleMarginUsd: number | null;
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

const collateralSchema = z.object({
  snapshot: z.object({
    subaccounts: z
      .array(
        z.object({
          subaccountIndex: z.number(),
          /** USDC deposited (plus realised results), raw units. */
          collateral: z.string().optional(),
          margin: z.object({ withdrawableQuoteCollateral: z.object({ value: z.number() }).optional() }).optional(),
        })
      )
      .default([]),
  }),
});

/**
 * Phoenix USDC the wallet's open hedges don't need, raw units:
 * max(0, min(Phoenix's withdrawable USDC, USDC collateral − the margin the
 * open hedges reserve)). Phoenix lets you withdraw down to its own initial
 * margin (1 ÷ 25 on SOL), far past the leverage a hedge was opened at, so its
 * withdrawable figure alone would strip the hedges' margin. 0 when the wallet
 * has no Phoenix account; null when Phoenix doesn't report the figures.
 * `open`: the wallet's open hedges on every market.
 */
export function idleMarginUnits(traderState: unknown, open: readonly Pick<HedgeOpen, "marginUnits">[]): bigint | null {
  if (!traderState) return BigInt(0);
  const cross = collateralSchema.parse(traderState).snapshot.subaccounts.find((s) => s.subaccountIndex === 0);
  if (!cross) return BigInt(0);
  const withdrawable = cross.margin?.withdrawableQuoteCollateral?.value;
  if (cross.collateral === undefined || withdrawable === undefined) return null;
  const reserved = open.reduce((s, h) => s + BigInt(h.marginUnits), BigInt(0));
  const free = BigInt(cross.collateral) - reserved;
  const idle = free < BigInt(withdrawable) ? free : BigInt(withdrawable);
  return idle > BigInt(0) ? idle : BigInt(0);
}

const usdc = (raw: string) => sumTokenUnits([raw], USDC_DECIMALS);
const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);

/** Net PnL as a share of the capital it took (0.0128 = +1.28%); null without capital. */
export function pnlReturn(netPnlUsd: number, capitalUsd: number): number | null {
  return capitalUsd > 0 ? netPnlUsd / capitalUsd : null;
}

/**
 * Closed positions from FundFlow's records: the hedges each close moved to
 * closed or soldBack (grouped by their close signature) with that close.
 * Hedges whose short closed but whose spot wasn't sold (closing) stay open
 * business: they're not here. Newest close first.
 */
export function buildClosedPositions(closed: readonly ClosedHedge[], closes: readonly HedgeClose[]): ClosedPosition[] {
  const closeBySignature = new Map(closes.map((c) => [c.signature, c]));
  return [...groupBy(closed, (h) => h.closeSignature)]
    .flatMap(([signature, hedges]): ClosedPosition[] => {
      const close = closeBySignature.get(signature);
      if (!close) return [];
      const soldBack = hedges.every((h) => h.state === "soldBack");
      const costUsd = sum(hedges.map((h) => usdc(h.spotCostUnits)));
      const proceedsUsd = usdc(close.spotProceedsUnits);
      const size = sum(hedges.map((h) => Number(h.shortSize)));
      const entryNotional = sum(hedges.map((h) => Number(h.shortSize) * h.shortEntryUsd));
      const short =
        soldBack || size <= 0 ? null : { size, entryUsd: entryNotional / size, exitUsd: close.shortExitUsd, pnlUsd: entryNotional - size * close.shortExitUsd };
      const marginUsd = sum(hedges.map((h) => usdc(h.marginUnits)));
      const capitalUsd = hedgedCapitalUsd([{ spotCostUsd: costUsd, marginUsd }]);
      // A sale back never had a short: no funding to wait for.
      const fundingUsd = short ? close.realisedFundingUsd : 0;
      const feesUsd = sum(hedges.map((h) => h.feesUsd)) + close.feesUsd;
      const spotPnl = proceedsUsd - costUsd;
      const netPnlUsd = spotPnl + (short?.pnlUsd ?? 0) + (fundingUsd ?? 0) - feesUsd;
      const openedAt = Math.min(...hedges.map((h) => h.openedAt));
      return [
        {
          symbol: close.symbol,
          status: soldBack ? "soldBack" : "closed",
          closeSignature: close.signature,
          spotSignature: soldBack ? null : close.spotSignature,
          openSignatures: hedges.map((h) => h.signature),
          shortSignatures: hedges.flatMap((h) => (h.shortSignature ? [h.shortSignature] : [])),
          hedges: hedges.length,
          openedAt,
          closedAt: close.closedAt,
          heldSeconds: Math.max(0, close.closedAt - openedAt),
          spot: { units: sumTokenUnits([close.spotUnits], hedges[0].spotDecimals), costUsd, proceedsUsd, pnlUsd: spotPnl },
          short,
          marginUsd,
          capitalUsd,
          leverage: short ? positionLeverage({ notionalUsd: entryNotional, usdcMarginUsd: marginUsd }) : null,
          fundingUsd,
          feesUsd,
          netPnlUsd,
          fundingPending: fundingUsd === null,
          netReturn: pnlReturn(netPnlUsd, capitalUsd),
        },
      ];
    })
    .sort((a, b) => b.closedAt - a.closedAt);
}

const CSV_COLUMNS = ["time_utc", "type", "market", "amount_usd", "fees_usd", "funding_usd", "spot_units", "short_size", "price_usd", "source", "transactions"] as const;

const csvCell = (value: string | number | null) => {
  const text = value === null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** History rows as CSV (RFC 4180), in the given order; amounts in dollars, unrounded. */
export function historyCsv(rows: readonly HistoryRow[]): string {
  const lines = rows.map((r) => {
    const signatures =
      r.kind === "opened" ? [r.signature, r.shortSignature] : r.kind === "closed" ? [r.signature, r.spotSignature] : [r.signature];
    return [
      new Date(r.time * 1000).toISOString(),
      r.kind,
      r.symbol,
      r.amountUsd,
      r.kind === "funding" ? null : r.feesUsd,
      r.kind === "closed" ? r.fundingUsd : null,
      r.kind === "funding" ? null : r.spotUnits,
      r.kind === "opened" || r.kind === "closed" ? r.shortSize : null,
      r.kind === "opened" || r.kind === "closed" ? r.priceUsd : null,
      r.source,
      [...new Set(signatures.filter((s): s is string => s !== null))].join(" "),
    ]
      .map(csvCell)
      .join(",");
  });
  return [CSV_COLUMNS.join(","), ...lines].join("\r\n") + "\r\n";
}

/**
 * One position's history: its opens and close (by signature) and Phoenix's
 * funding payments on its market while it was open (`to` null: still open).
 */
export function positionHistory<T extends HistoryRow>(
  history: readonly T[],
  position: { symbol: string; openSignatures: readonly string[]; closeSignature: string | null; openedAt: number; closedAt: number | null }
): T[] {
  return history.filter((r) => {
    if (r.kind === "opened") return position.openSignatures.includes(r.signature);
    if (r.kind === "funding") return r.symbol === position.symbol && r.time >= position.openedAt && (position.closedAt === null || r.time <= position.closedAt);
    return r.signature === position.closeSignature;
  });
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

export function buildPortfolio(input: PortfolioInput): PortfolioView {
  const account = crossAccount(input.traderState);
  const liquidationOf = (symbol: string) => {
    const entry = Object.entries(account?.margin.positions ?? {}).find(([s]) => s.toUpperCase() === symbol);
    const price = entry?.[1].liquidationPrice?.ui;
    return price === undefined ? null : Number(price);
  };

  const oldestFirst = [...input.open].sort((a, b) => a.openedAt - b.openedAt);
  const cards: HedgeCard[] = [...groupBy(oldestFirst, (h) => h.symbol)].map(([symbol, hedges]) => {
    const spotUnits = sum(hedges.map((h) => sumTokenUnits([h.spotUnits], h.spotDecimals)));
    const spotCostUsd = sum(hedges.map((h) => usdc(h.spotCostUnits)));
    const spotPrice = input.spotPrices[hedges[0].spotMint] ?? null;
    const spotValue = spotPrice === null ? null : valueUsd(spotUnits, spotPrice);
    const spotPnl = spotValue === null ? null : spotValue - spotCostUsd;
    const feesUsd = sum(hedges.map((h) => h.feesUsd));
    const hedgedShort = sum(hedges.map((h) => Number(h.shortSize)));
    const mark = input.markPrices[symbol] ?? null;
    const rate = input.hourlyRates[symbol];
    const marginUsd = sum(hedges.map((h) => usdc(h.marginUnits)));
    const leverage = positionLeverage({ notionalUsd: sum(hedges.map((h) => Number(h.shortSize) * h.shortEntryUsd)), usdcMarginUsd: marginUsd });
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
          : liquidationPriceUsd({ margin: "usdc", entryPriceUsd: position.entryUsd, leverage, maintenanceFraction: maintenance })),
      riskState: account?.margin.riskState ?? null,
    };

    const shortSize = short?.size ?? 0;
    const nextPayment = rate === undefined || mark === null || !short ? null : rate * valueUsd(shortSize, mark);
    const daily = nextPayment === null ? null : nextPayment * 24;
    const netDeltaUnits = unhedgedUnits(spotUnits, shortSize);
    const capitalUsd = hedgedCapitalUsd([{ spotCostUsd, marginUsd }]);
    const openedAt = Math.min(...hedges.map((h) => h.openedAt));
    const pricePnl = spotPnl === null || !short || short.pnlUsd === null ? null : spotPnl + short.pnlUsd;
    const netPnl = pricePnl === null || !short ? null : pricePnl + short.fundingUsd - feesUsd;
    return {
      symbol,
      openSignatures: hedges.map((h) => h.signature),
      shortSignatures: hedges.flatMap((h) => (h.shortSignature ? [h.shortSignature] : [])),
      spotMint: hedges[0].spotMint,
      hedges: hedges.length,
      openedAt,
      spot: { units: spotUnits, costUsd: spotCostUsd, priceUsd: spotPrice, valueUsd: spotValue, pnlUsd: spotPnl },
      short,
      marginUsd,
      capitalUsd,
      leverage,
      feesUsd,
      returnOnCapital: returnOnCapitalSoFar({ fundingUsd: short?.fundingUsd ?? 0, stakingUsd: 0, feesUsd, capitalUsd, holdDays: (input.now - openedAt) / DAY }),
      pricePnlUsd: pricePnl,
      netPnlUsd: netPnl,
      netReturn: netPnl === null ? null : pnlReturn(netPnl, capitalUsd),
      heldSeconds: Math.max(0, input.now - openedAt),
      netDeltaUnits,
      netDeltaUsd: spotPrice === null ? null : valueUsd(netDeltaUnits, spotPrice),
      liquidationRise: short?.liquidationUsd != null && mark !== null ? liquidationRise(short.liquidationUsd, mark) : null,
      breakEvenDays: daily === null ? null : remainingBreakEvenDays({ feesUsd, earnedUsd: short?.fundingUsd ?? 0, dailyUsd: daily }),
      nextPaymentUsd: nextPayment,
      nextPaymentInSeconds: secondsToNextHour(input.now),
    };
  });

  const unhedged: UnhedgedSpot[] = [...groupBy([...input.spotOnly, ...input.closing], (h) => `${h.symbol}:${h.state}`).values()].map((hedges) => {
    const [first] = hedges;
    const units = hedges.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0)).toString();
    const price = input.spotPrices[first.spotMint];
    return {
      symbol: first.symbol,
      state: first.state === "closing" ? "closing" : "spotOnly",
      spotUnits: units,
      spotDecimals: first.spotDecimals,
      spotMint: first.spotMint,
      valueUsd: price === undefined ? null : valueUsd(sumTokenUnits([units], first.spotDecimals), price),
    };
  });

  // Phoenix's portfolio value holds the USDC margin and the shorts' results; the spot is in the wallet.
  const spotValues = [...cards.map((c) => c.spot.valueUsd), ...unhedged.map((u) => u.valueUsd)];
  const phoenixValue = account ? Number(account.margin.portfolioValue.ui) : 0;
  const equityUsd = spotValues.some((v) => v === null) ? null : sum(spotValues.map(Number)) + phoenixValue;
  const idle = idleMarginUnits(input.traderState, input.open);

  const firstOpen = cards.length ? Math.min(...cards.map((c) => c.openedAt)) : input.now;
  const openFunding = sum(cards.map((c) => c.short?.fundingUsd ?? 0));
  const inHedgesUsd = hedgedCapitalUsd(cards.map((c) => ({ spotCostUsd: c.spot.costUsd, marginUsd: c.marginUsd })));
  const closedPositions = buildClosedPositions(input.closed, input.closes);
  const unrealisedPnlUsd = totalNetPnlUsd(cards.map((c) => c.netPnlUsd));
  const realisedPnlUsd = sum(closedPositions.map((p) => p.netPnlUsd));
  const everCapital = inHedgesUsd + sum(closedPositions.map((p) => p.capitalUsd));

  const opens = [...input.open, ...input.spotOnly, ...input.closing, ...input.closed];
  const soldBack = new Set(input.closed.flatMap((h) => (h.state === "soldBack" ? [h.closeSignature] : [])));
  const history: HistoryRow[] = [
    ...opens.map((h): HistoryRow => ({
      kind: "opened",
      time: h.openedAt,
      symbol: h.symbol,
      amountUsd: usdc(h.spotCostUnits),
      signature: h.signature,
      shortSignature: h.shortSignature,
      source: "FundFlow",
      spotToken: h.symbol,
      spotUnits: sumTokenUnits([h.spotUnits], h.spotDecimals),
      shortSize: Number(h.shortSize),
      priceUsd: h.shortEntryUsd,
      feesUsd: h.feesUsd,
    })),
    ...input.closes.map((c): HistoryRow => {
      const decimals = opens.find((h) => h.symbol === c.symbol)?.spotDecimals ?? 0;
      const spotUnits = sumTokenUnits([c.spotUnits], decimals);
      const base = { time: c.closedAt, symbol: c.symbol, signature: c.signature, source: "FundFlow" as const, spotToken: c.symbol, spotUnits, feesUsd: c.feesUsd };
      if (soldBack.has(c.signature)) return { kind: "soldBack", ...base, amountUsd: usdc(c.spotProceedsUnits) };
      return {
        kind: "closed",
        ...base,
        amountUsd: usdc(c.spotProceedsUnits) + usdc(c.withdrawnUnits),
        spotSignature: c.spotSignature,
        shortSize: Number(c.shortSize),
        priceUsd: c.shortExitUsd,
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
    totalFundingUsd: openFunding + sum(closedPositions.map((p) => p.fundingUsd ?? 0)),
    returnOnCapital: returnOnCapitalSoFar({
      fundingUsd: openFunding,
      stakingUsd: 0,
      feesUsd: sum(cards.map((c) => c.feesUsd)),
      capitalUsd: inHedgesUsd,
      holdDays: (input.now - firstOpen) / DAY,
    }),
    unrealisedPnlUsd,
    realisedPnlUsd,
    realisedPending: closedPositions.filter((p) => p.fundingPending).length,
    netReturn: unrealisedPnlUsd === null ? null : pnlReturn(unrealisedPnlUsd + realisedPnlUsd, everCapital),
    cards,
    closedPositions,
    unhedged,
    idleMarginUsd: idle === null ? null : usdc(idle.toString()),
    history,
    series: equityUsd === null ? input.snapshots : [...input.snapshots, { takenAt: input.now, equityUsd }],
    asOf: input.now,
  };
}
