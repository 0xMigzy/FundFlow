// Pure functions behind the spot hedge scanner.
import type { Asset, Market } from "@/lib/overview-model";
import { gradeMarket, LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD, type FailedCheck, type Grade } from "@/lib/grades";
import { checkFacts, failedChecks, hedgeChecks, NO_CHECK_INPUTS, type CheckInputs, type HedgeChecks } from "@/lib/hedge-checks";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  fundingFlipped,
  hedgeReturn,
  paidDays,
  priceDifference,
  spotPerpFeesBps,
  standardCapitalUsd,
} from "@/lib/math";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "@/lib/spot-quotes";
import { historyKey, HOLD_DAYS, marketUrl, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID, type VenueId } from "@/lib/venues";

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
  /** Days of funding that pay back the fees; null when funding doesn't pay. */
  breakEvenDays: number | null;
  netApr: number;
  /** Net yearly return on everything the hedge ties up (the spot plus the same in USDC margin); always above 0. */
  returnOnCapital: number;
  /** CoinGecko checks on a $1,000 hedge; the preview reruns them for the amount you enter. */
  checks: HedgeChecks;
  /** What the checks read, for that rerun; null without CoinGecko data. */
  checkInputs: CheckInputs | null;
  /** graded, or building while the market has under 7 days of history. */
  status: "graded" | "building";
  grade: Grade | null;
  failed: FailedCheck[];
  /** The grade in plain words: "B: funding paid 6 of 7 days, exit liquidity $2.1M, peg gap 0.3%". */
  summary: string;
  flags: Flag[];
};

const pickAsset = ({ key, kind, symbol, name, image }: ScannerAsset): ScannerAsset => ({ key, kind, symbol, name, image });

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

const isThin = (m: { openInterestUsd: number; volume24hUsd: number }) =>
  m.openInterestUsd < LIQUIDITY_MIN_OPEN_INTEREST_USD || m.volume24hUsd < LIQUIDITY_MIN_VOLUME_24H_USD;

/**
 * Hedges: one row per Phoenix market whose spot token passes the Jupiter
 * checks and that pays after fees, best return on capital first. Fees,
 * break-even and returns don't depend on the amount: every cost and the
 * funding scale with it.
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
  /** CoinGecko check inputs per asset key (see src/lib/hedge-checks.ts). */
  checkInputs?: Record<string, CheckInputs>;
}): SpotRow[] {
  const usOpen = isUsStockMarketOpen(input.now);
  const nowSeconds = input.now.getTime() / 1000;
  const rows: SpotRow[] = [];
  for (const m of input.markets) {
    if (m.venue.id !== SPOT_PERP_VENUE_ID || m.apr <= 0) continue;
    const quote = input.quotes[m.asset.key];
    if (!quote || !isSpotLegVerified(quote, input.spotMints[m.asset.key], nowSeconds)) continue;
    const feesBps = spotPerpFeesBps({ perpTakerFeeBps: m.venue.takerFeeBps, perpSpreadPercent: m.spreadPercent ?? 0, spotCostBps: quote.costBps });
    const feesUsd = bpsOfUsd(SPOT_PERP_SIZE_USD, feesBps);
    const projected = hedgeReturn({
      amountUsd: SPOT_PERP_SIZE_USD,
      hourlyRate: m.hourlyRate,
      feesUsd,
      capitalUsd: standardCapitalUsd(SPOT_PERP_SIZE_USD),
      holdDays: HOLD_DAYS,
    });
    // Only hedges that pay after fees.
    if (projected.returnOnCapital === null || projected.returnOnCapital <= 0) continue;
    const checkInputs = input.checkInputs?.[m.asset.key] ?? null;
    const checks = hedgeChecks({
      ...(checkInputs ?? NO_CHECK_INPUTS),
      apr: m.apr,
      hourlyRate: m.hourlyRate,
      amountUsd: SPOT_PERP_SIZE_USD,
      tokenised: m.asset.kind === "rwa",
    });

    const key = historyKey(m.venue.id, m.symbol);
    const equity = m.asset.assetType === "stock" || m.asset.assetType === "etf";
    const dayAgo = input.dayAgoRates?.[key];
    const flags: Flag[] = [];
    if (isThin(m)) flags.push("thinBook");
    if (dayAgo !== undefined && fundingFlipped(m.hourlyRate, dayAgo)) flags.push("fundingFlipped");
    if (equity && !usOpen) flags.push("marketClosed");
    const days = breakEvenDays(feesUsd, dailyFundingUsd(SPOT_PERP_SIZE_USD, m.hourlyRate));
    const history = input.weeks[key] ?? null;
    const graded = gradeMarket({
      coingeckoFailed: failedChecks(checks),
      history,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.volume24hUsd,
      spreadPercent: m.spreadPercent,
      breakEvenDays: days,
      marketClosed: equity ? !usOpen : null,
    });
    rows.push({
      key,
      asset: pickAsset(m.asset),
      venue: { id: m.venue.id, name: m.venue.name },
      symbol: m.symbol,
      marketUrl: marketUrl(m.venue.id, m.symbol),
      hourlyRate: m.hourlyRate,
      apr: m.apr,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.volume24hUsd,
      spreadPercent: m.spreadPercent,
      feesBps,
      breakEvenDays: days,
      netApr: projected.netApr,
      returnOnCapital: projected.returnOnCapital,
      checks,
      checkInputs,
      status: graded.grade === null ? "building" : "graded",
      grade: graded.grade,
      failed: graded.failed,
      summary: gradeSummary(graded.grade, checkFacts(checks, history ? paidDays(history) : null)),
      flags,
    });
  }
  return rows.sort((a, b) => b.returnOnCapital - a.returnOnCapital || b.apr - a.apr);
}

/** "B: funding paid 6 of 7 days, exit liquidity $2.1M" or "Building history: exit liquidity $2.1M". */
export function gradeSummary(grade: Grade | null, facts: readonly string[]): string {
  const head = grade ?? "Building history";
  return facts.length ? `${head}: ${facts.join(", ")}` : head;
}

/** Overview's pick: the first coin (or TradFi market) in Earn's order; every row pays after fees. */
export function topSpotRow(rows: readonly SpotRow[], kind: ScannerAsset["kind"]): SpotRow | null {
  return rows.find((r) => r.asset.kind === kind) ?? null;
}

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
