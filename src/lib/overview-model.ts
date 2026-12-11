// Pure functions that turn CoinGecko tickers into what Home and Scan show, and
// order Home's hedges from Earn's rows. No network access here; src/lib/overview.ts
// loads the inputs.
import type { AssetInfo, RwaInfo } from "@/lib/coingecko";
import type { IntervalTicker } from "@/lib/funding-intervals";
import {
  dailyFundingUsd,
  feesPerThousandDepositedUsd,
  fundingAprFromHourlyRate,
  hourlyRateFromPercent,
  perThousandPerDayUsd,
  rowReturn,
  type RowReturnInputs,
} from "@/lib/math";
import { LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD } from "@/lib/grades";
import type { ScanVenue } from "@/lib/scan-routes";
import type { SpotRow } from "@/lib/scanner-model";
import { EXAMPLE_HOLD_DAYS, riskRank } from "@/lib/earn-view";
import { DEFAULT_LEVERAGE, venueById, type VenueId, type VenueType } from "@/lib/venues";

export type Asset = {
  /** Unique across coins and real-world assets, e.g. "coin:solana", "rwa:nvidia". */
  key: string;
  kind: "coin" | "rwa";
  id: string;
  symbol: string;
  name: string;
  image: string;
  /** stock, etf or commodity for real-world assets. */
  assetType: string | null;
};

/** A market's venue: plain data, so markets can be cached and sent to the browser. */
export type MarketVenue = {
  id: VenueId;
  name: string;
  type: VenueType;
  /** This market's taker fee in bps (the venue's base fee unless the venue sets it per market). */
  takerFeeBps: number;
};

export type Market = {
  venue: MarketVenue;
  /** Venue's market symbol, e.g. "JUP-PERP_USDC". */
  symbol: string;
  asset: Asset;
  hourlyRate: number;
  /** Hours one funding rate covers on this market. */
  intervalHours: number;
  apr: number;
  spreadPercent: number | null;
  openInterestUsd: number;
  volume24hUsd: number;
  priceUsd: number | null;
  /** Deep enough (the liquidity check's open interest and 24h volume minimums) to be suggested. */
  eligible: boolean;
};

/** Joins Solana venues' tickers with CoinGecko asset data. Other venues' tickers and tickers without a known asset (no logo) are dropped. */
export function toMarkets(
  tickers: readonly IntervalTicker[],
  coins: Record<string, AssetInfo>,
  rwas: Record<string, RwaInfo>
): Market[] {
  const markets: Market[] = [];
  for (const t of tickers) {
    const venue = venueById(t.venueId);
    if (!venue || venue.type !== "solana") continue;
    let asset: Asset | null = null;
    const rwa = t.rwaId ? rwas[t.rwaId] : undefined;
    const coin = t.coinId ? coins[t.coinId] : undefined;
    if (rwa && t.rwaId) {
      asset = { key: `rwa:${t.rwaId}`, kind: "rwa", id: t.rwaId, ...rwa };
    } else if (coin && t.coinId) {
      asset = { key: `coin:${t.coinId}`, kind: "coin", id: t.coinId, ...coin, assetType: null };
    }
    if (!asset) continue;
    const hourlyRate = hourlyRateFromPercent(t.fundingRatePercent, t.fundingIntervalHours);
    markets.push({
      venue: { id: venue.id, name: venue.name, type: venue.type, takerFeeBps: t.takerFeeBps },
      symbol: t.symbol,
      asset,
      hourlyRate,
      intervalHours: t.fundingIntervalHours,
      apr: fundingAprFromHourlyRate(hourlyRate),
      spreadPercent: t.spreadPercent,
      openInterestUsd: t.openInterestUsd,
      volume24hUsd: t.volume24hUsd,
      priceUsd: t.priceUsd,
      eligible:
        t.openInterestUsd >= LIQUIDITY_MIN_OPEN_INTEREST_USD && t.volume24hUsd >= LIQUIDITY_MIN_VOLUME_24H_USD,
    });
  }
  return markets;
}

// ---------------------------------------------------------------------------
// Home: Earn's rows with their return, the one to lead with, and the table

/** Every return Home shows: rowReturn over EXAMPLE_HOLD_DAYS at DEFAULT_LEVERAGE (1×), as Earn ranks. */
export function overviewReturn(row: RowReturnInputs) {
  return rowReturn(row, EXAMPLE_HOLD_DAYS, DEFAULT_LEVERAGE);
}

/** A hedge with its Net ROC (overviewReturn), which may be negative: the 7-day hold is an example, never a filter. */
export type WithReturn<T> = { row: T; returnOnCapital: number };

/** Every row with its Net ROC, best return first. */
export function withReturns<T extends RowReturnInputs>(rows: readonly T[]): WithReturn<T>[] {
  // Every row has capital and the hold is fixed, so there is always a figure.
  return rows.map((row) => ({ row, returnOnCapital: overviewReturn(row).returnOnCapital ?? 0 })).sort((a, b) => b.returnOnCapital - a.returnOnCapital);
}

type Graded = Pick<SpotRow, "grade">;

/**
 * The hedge Home leads with, from the rows whose Net ROC is positive, best
 * first: the best graded A or B; else the best ungraded one, flagged
 * unproven; null when neither pays (nothing at all, or only grade C).
 */
export function bestHedge<T extends Graded>(rows: readonly WithReturn<T>[]): (WithReturn<T> & { unproven: boolean }) | null {
  const paying = rows.filter((r) => r.returnOnCapital > 0).sort((a, b) => b.returnOnCapital - a.returnOnCapital);
  const graded = paying.find((p) => p.row.grade === "A" || p.row.grade === "B");
  if (graded) return { ...graded, unproven: false };
  const ungraded = paying.find((p) => p.row.grade === null);
  return ungraded ? { ...ungraded, unproven: true } : null;
}

/** Rows in Home's table. */
export const HOME_TABLE_ROWS = 5;

/** Home's table: up to HOME_TABLE_ROWS rows by risk grade (A, B, C, then ungraded), then return, whatever their 7-day example nets. */
export function homeTable<T extends Graded>(rows: readonly WithReturn<T>[]): WithReturn<T>[] {
  return [...rows].sort((a, b) => riskRank(a.row) - riskRank(b.row) || b.returnOnCapital - a.returnOnCapital).slice(0, HOME_TABLE_ROWS);
}

/** Home's example deposit: every "per $1,000" figure. */
export const DEPOSIT_USD = 1_000;

export type ThousandFigures = {
  /** Bought on Jupiter, and the same amount shorted on Phoenix. */
  legUsd: number;
  /** The rest of the deposit: margin backing the short. */
  marginUsd: number;
  /** What one day of today's funding pays on the leg, before fees. */
  dayEarnedUsd: number;
  /** Every fee to open and close. */
  feesUsd: number;
  /** A day's net after fees: perThousandPerDayUsd of the Net ROC. */
  perDayUsd: number;
  /** Days of funding that pay back the fees; null when the row has none. */
  breakEvenDays: number | null;
};

/** A hedge on DEPOSIT_USD of total capital (both legs plus margin) at its Net ROC. */
export function perThousandFigures(row: Pick<SpotRow, "hourlyRate" | "feesBps" | "capitalPerDollar" | "breakEvenDays">, returnOnCapital: number): ThousandFigures {
  const legUsd = DEPOSIT_USD / row.capitalPerDollar;
  return {
    legUsd,
    marginUsd: DEPOSIT_USD - legUsd,
    dayEarnedUsd: dailyFundingUsd(legUsd, row.hourlyRate),
    feesUsd: feesPerThousandDepositedUsd(row.feesBps, row.capitalPerDollar),
    perDayUsd: perThousandPerDayUsd(returnOnCapital),
    breakEvenDays: row.breakEvenDays,
  };
}

/** Markets FundFlow reads across Scan's venues: each venue's route-leg markets, summed. */
export function marketsTracked(venues: readonly Pick<ScanVenue, "markets">[]): number {
  return venues.reduce((n, v) => n + v.markets, 0);
}

/** Earn, its search pre-filled with this coin. */
export const earnHref = (symbol: string) => `/earn?coin=${encodeURIComponent(symbol)}`;
