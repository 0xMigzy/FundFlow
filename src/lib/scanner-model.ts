// Pure functions behind the Spot + perp scanner.
import type { Benchmark } from "@/lib/benchmark";
import type { Asset, Market } from "@/lib/discover-model";
import {
  gradeMarket,
  LIQUIDITY_MIN_OPEN_INTEREST_USD,
  LIQUIDITY_MIN_VOLUME_24H_USD,
  type FailedCheck,
  type Grade,
} from "@/lib/grades";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  aprDifferencePoints,
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  fundingFlipped,
  netApr,
  priceDifference,
  spotPerpFeesBps,
} from "@/lib/math";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "@/lib/spot-quotes";
import { historyKey, HOLD_DAYS, phoenixMarketUrl, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID, type VenueId } from "@/lib/venues";

/** Market data older than this shows "Data delayed". */
export const DATA_DELAYED_AFTER_MS = 5 * 60_000;

export function isDataDelayed(fetchedAtMs: number, nowMs: number): boolean {
  return nowMs - fetchedAtMs > DATA_DELAYED_AFTER_MS;
}

export type Flag = "thinBook" | "fundingFlipped" | "marketClosed";

export type ScannerAsset = Pick<Asset, "key" | "kind" | "symbol" | "name" | "image">;
export type ScannerVenue = { id: VenueId; name: string };

export type SpotRow = {
  key: string;
  asset: ScannerAsset;
  venue: ScannerVenue;
  symbol: string;
  marketUrl: string;
  hourlyRate: number;
  apr: number;
  openInterestUsd: number;
  volume24hUsd: number;
  spreadPercent: number | null;
  /** All hedge costs in bps of the amount: Phoenix taker fee twice, its spread, the Jupiter round trip. */
  feesBps: number;
  breakEvenDays: number | null;
  netApr: number;
  /** The other venues' median funding on this asset, and Phoenix's APR minus it in percentage points; null under the venue minimum. */
  benchmark: (Benchmark & { gapPoints: number }) | null;
  /** graded, or building while the market has under 7 days of history. */
  status: "graded" | "building";
  grade: Grade | null;
  failed: FailedCheck[];
  flags: Flag[];
};

const pickAsset = ({ key, kind, symbol, name, image }: ScannerAsset): ScannerAsset => ({ key, kind, symbol, name, image });
const pickVenue = (m: { venue: ScannerVenue }): ScannerVenue => ({ id: m.venue.id, name: m.venue.name });

/** How far the Jupiter spot price may sit from Phoenix's price before the token doesn't count as the same asset. */
export const SPOT_PRICE_MAX_DEVIATION = 0.05;

/**
 * The spot leg can be bought on Jupiter: a round-trip quote, under the maximum
 * age, for the coin's current Solana mint, which Jupiter verifies, at a price
 * that tracks the Phoenix perp. Checked by mint, not by ticker.
 */
export function isSpotLegVerified(quote: SpotQuote | undefined, mint: string | undefined, nowSeconds: number): boolean {
  if (!quote || !mint || quote.mint !== mint || !quote.verified) return false;
  if (nowSeconds - quote.quotedAt > SPOT_QUOTE_MAX_AGE_SECONDS) return false;
  if (quote.spotPriceUsd === null || quote.perpPriceUsd === null || quote.perpPriceUsd <= 0) return false;
  return Math.abs(priceDifference(quote.spotPriceUsd, quote.perpPriceUsd)) <= SPOT_PRICE_MAX_DEVIATION;
}

/**
 * Spot + perp: one row per Phoenix market where shorts are paid and whose spot
 * token passes the Jupiter checks, best net APR first. Fees, break-even and net
 * APR don't depend on the amount: every cost and the funding scale with it.
 */
export function buildSpotRows(input: {
  markets: readonly Market[];
  weeks: Record<string, number[] | null>;
  quotes: Record<string, SpotQuote>;
  /** Solana mint of each asset's spot token, from CoinGecko. */
  spotMints: Record<string, string>;
  now: Date;
  /** Hourly funding rate per history key from the snapshot nearest 24 hours ago. */
  dayAgoRates?: Record<string, number>;
  /** Market median per asset key (see src/lib/benchmark.ts). */
  benchmarks?: Record<string, Benchmark>;
}): SpotRow[] {
  const usOpen = isUsStockMarketOpen(input.now);
  const nowSeconds = input.now.getTime() / 1000;
  const rows: SpotRow[] = [];
  for (const m of input.markets) {
    if (m.venue.id !== SPOT_PERP_VENUE_ID || m.apr <= 0) continue;
    const quote = input.quotes[m.asset.key];
    if (!quote || !isSpotLegVerified(quote, input.spotMints[m.asset.key], nowSeconds)) continue;

    const key = historyKey(m.venue.id, m.symbol);
    const equity = m.asset.assetType === "stock" || m.asset.assetType === "etf";
    const dayAgo = input.dayAgoRates?.[key];
    const flags: Flag[] = [];
    if (isThin(m)) flags.push("thinBook");
    if (dayAgo !== undefined && fundingFlipped(m.hourlyRate, dayAgo)) flags.push("fundingFlipped");
    if (equity && !usOpen) flags.push("marketClosed");

    const feesBps = spotPerpFeesBps({
      perpTakerFeeBps: m.venue.takerFeeBps,
      perpSpreadPercent: m.spreadPercent ?? 0,
      spotCostBps: quote.costBps,
    });
    const feesUsd = bpsOfUsd(SPOT_PERP_SIZE_USD, feesBps);
    const days = breakEvenDays(feesUsd, dailyFundingUsd(SPOT_PERP_SIZE_USD, m.hourlyRate));
    const graded = gradeMarket({
      history: input.weeks[key] ?? null,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.volume24hUsd,
      spreadPercent: m.spreadPercent,
      breakEvenDays: days,
      marketClosed: equity ? !usOpen : null,
    });
    const benchmark = input.benchmarks?.[m.asset.key];
    rows.push({
      key,
      asset: pickAsset(m.asset),
      venue: pickVenue(m),
      symbol: m.symbol,
      marketUrl: phoenixMarketUrl(m.symbol),
      hourlyRate: m.hourlyRate,
      apr: m.apr,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.volume24hUsd,
      spreadPercent: m.spreadPercent,
      feesBps,
      breakEvenDays: days,
      netApr: netApr({ amountUsd: SPOT_PERP_SIZE_USD, hourlyRate: m.hourlyRate, feesUsd, holdDays: HOLD_DAYS }),
      benchmark: benchmark ? { ...benchmark, gapPoints: aprDifferencePoints(m.apr, benchmark.medianApr) } : null,
      status: graded.grade === null ? "building" : "graded",
      grade: graded.grade,
      failed: graded.failed,
      flags,
    });
  }
  return rows.sort((a, b) => b.netApr - a.netApr || b.apr - a.apr);
}

/**
 * Discover's pick: the scanner's first coin (or TradFi market) that still pays
 * after fees. Rows are already in the scanner's order.
 */
export function topSpotRow(rows: readonly SpotRow[], kind: ScannerAsset["kind"]): SpotRow | null {
  return rows.find((r) => r.asset.kind === kind && r.netApr > 0) ?? null;
}

const isThin = (m: { openInterestUsd: number; volume24hUsd: number }) =>
  m.openInterestUsd < LIQUIDITY_MIN_OPEN_INTEREST_USD || m.volume24hUsd < LIQUIDITY_MIN_VOLUME_24H_USD;

// ---------------------------------------------------------------------------
// Filters

export type MarketType = "crypto" | "tradfi" | "all";

export type RowFilters = {
  query: string;
  marketType: MarketType;
  /** Starred asset keys when "Watchlist only" is on; null when it's off. */
  watchlist: readonly string[] | null;
};

export function filterRows<T extends { asset: ScannerAsset }>(rows: readonly T[], f: RowFilters): T[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !r.asset.symbol.toLowerCase().includes(q) && !r.asset.name.toLowerCase().includes(q)) return false;
    if (f.marketType === "crypto" && r.asset.kind !== "coin") return false;
    if (f.marketType === "tradfi" && r.asset.kind !== "rwa") return false;
    if (f.watchlist && !f.watchlist.includes(r.asset.key)) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Tokenized stocks

/** The xStocks token (on Solana) for a real-world asset symbol: NVDA → NVDAx. */
export function xstockCoinId(rwaSymbol: string, xstocks: readonly { id: string; symbol: string }[]): string | null {
  const wanted = `${rwaSymbol.toLowerCase()}x`;
  return xstocks.find((c) => c.symbol.toLowerCase() === wanted)?.id ?? null;
}
