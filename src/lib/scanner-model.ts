// Pure functions behind Earn's hedge rows: spot bought on Jupiter, the same
// size shorted on Phoenix with USDC margin.
import type { Asset, Market } from "@/lib/overview-model";
import { gradeMarket, LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD, type FailedCheck, type Grade } from "@/lib/grades";
import { checkFacts, failedChecks, hedgeChecks, NO_CHECK_INPUTS, type CheckInputs, type HedgeChecks } from "@/lib/hedge-checks";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyEarnedUsd,
  fundingFlipped,
  leverageLimitsFrom,
  paidDays,
  priceDifference,
  rowReturn,
  spotPerpFeesBps,
  standardCapitalUsd,
  type LeverageLimits,
} from "@/lib/math";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "@/lib/spot-quotes";
import { EXAMPLE_HOLD_DAYS } from "@/lib/earn-view";
import type { FundingAverage } from "@/lib/history";
import { historyKey, marketUrl, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID, type VenueId } from "@/lib/venues";

export type Flag = "thinBook" | "fundingFlipped" | "marketClosed";

export type ScannerAsset = Pick<Asset, "key" | "kind" | "symbol" | "name" | "image">;
export type ScannerVenue = { id: VenueId; name: string };

/**
 * "Will it last" in three words, from the lasting check (CoinGecko median of
 * other venues) and the stored history:
 * - marketWide: Phoenix within ±50% of the median, or below it (the funding is paid across the market);
 * - aboveMost: Phoenix above that band, up to "Phoenix only" (over twice the median, or the market pays shorts nothing);
 * - unproven: no median (under 3 venues) or under 7 days of history (no grade yet).
 */
export type Lasting = "marketWide" | "aboveMost" | "unproven";

/** See Lasting. */
export function lastingOf(lasting: HedgeChecks["lasting"], history: readonly number[] | null): Lasting {
  if (!lasting || history === null) return "unproven";
  return lasting.verdict === "marketWide" || lasting.verdict === "belowMarket" ? "marketWide" : "aboveMost";
}

/** The market's tag: Crypto for a coin; a tokenised real-world asset's type (Stock, ETF, Commodity), TradFi when CoinGecko gives none we know. */
export function marketCategory(asset: Pick<Asset, "kind" | "assetType">): string {
  if (asset.kind === "coin") return "Crypto";
  switch (asset.assetType) {
    case "stock":
      return "Stock";
    case "etf":
      return "ETF";
    case "commodity":
      return "Commodity";
    default:
      return "TradFi";
  }
}

/**
 * One hedge on a Phoenix market. Yields are on the funding basis
 * `avgHourlyRate` (the 7-day average of Phoenix's hourly funding): any hold's
 * return is recomputed from it, `feesBps` and `capitalPerDollar` (earn-view.ts
 * earnReturn); `netApr` and `returnOnCapital` are that over the example hold
 * (earn-view.ts EXAMPLE_HOLD_DAYS), negative when the fees take longer.
 * `hourlyRate` and `apr` stay live: the listing rule, the checks and the
 * pre-sign rechecks read them.
 */
export type SpotRow = {
  /** The market's history key. */
  key: string;
  asset: ScannerAsset;
  venue: ScannerVenue;
  symbol: string;
  marketUrl: string;
  /** Phoenix's current hourly rate (live): who pays whom now, the checks and execution's rechecks. */
  hourlyRate: number;
  /** fundingAprFromHourlyRate(hourlyRate): live, like hourlyRate. */
  apr: number;
  /** The yields' funding basis: mean of the stored hourly rates over the last 7 days (what exists when under 7), `hourlyRate` with none. */
  avgHourlyRate: number;
  /** Days of hours behind avgHourlyRate (hours ÷ 24, at most 7); null when it fell back to the current rate. */
  avgDays: number | null;
  /** The current rate shown as the next hour's estimate (= hourlyRate); not used in the yields. */
  nextHourRate: number;
  openInterestUsd: number;
  volume24hUsd: number;
  spreadPercent: number | null;
  /** All hedge costs in bps of the amount: Phoenix taker fee twice, its spread, the Jupiter round trip. */
  feesBps: number;
  /** No staking: what math.ts rowReturn reads as none. */
  stakingYield: null;
  /** Capital per $1 hedged at 1×: the spot plus the same in USDC margin (2). */
  capitalPerDollar: number;
  /** Days of funding that pay back the fees, whatever the hold; null when the hedge doesn't earn. */
  breakEvenDays: number | null;
  /** Funding after fees, yearly, on the hedge size, at the row's hold. */
  netApr: number;
  /** Net yearly return on everything the hedge ties up (capitalPerDollar per $1), at the row's hold. */
  returnOnCapital: number;
  /** CoinGecko checks on a $1,000 hedge; the preview reruns them for the amount you enter. */
  checks: HedgeChecks;
  /** What the checks read, for that rerun; null without CoinGecko data. */
  checkInputs: CheckInputs | null;
  /** Venues behind the CoinGecko median; null without one. */
  medianVenues: number | null;
  lasting: Lasting;
  /** The spot token's exit liquidity (CoinGecko, top Solana pools); null without data. */
  spotLiquidityUsd: number | null;
  /** "Crypto", "Stock", "ETF", "Commodity" or "TradFi". */
  category: string;
  /** graded, or building while the market has under 7 days of history. */
  status: "graded" | "building";
  grade: Grade | null;
  failed: FailedCheck[];
  /** The grade in plain words: "B: funding paid 6 of 7 days, exit liquidity $2.1M, peg gap 0.3%" (the peg of a tokenised stock). */
  summary: string;
  flags: Flag[];
  /** Phoenix's live leverage limits for this market (tiers in dollars at the mark); null when Phoenix doesn't publish them. */
  leverageLimits: LeverageLimits | null;
  /** Phoenix's price for the market, from its ticker; null when unknown. */
  markPriceUsd: number | null;
  /** Phoenix's part of the fees in bps: taker fee twice and the spread (no spot cost). */
  perpFeesBps: number;
};

/** Phoenix's leverage tiers per upper-case market symbol, as phoenix-sdk.ts phoenixLeverageTiers reads them. */
export type PhoenixLeverageTiers = Record<
  string,
  { lotDecimals: number; leverageTiers: readonly { maxLeverage: number; maxSizeBaseLots: number }[]; maintenanceBps: number | null }
>;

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

type RowContext = {
  weeks: Record<string, number[] | null>;
  averages?: Record<string, FundingAverage>;
  dayAgoRates?: Record<string, number>;
  usOpen: boolean;
  leverageTiers?: PhoenixLeverageTiers;
};

function rowLeverageLimits(m: Market, tiers: PhoenixLeverageTiers | undefined): LeverageLimits | null {
  const t = tiers?.[m.symbol.toUpperCase()];
  if (!t || m.priceUsd === null) return null;
  return leverageLimitsFrom({ tiers: t.leverageTiers, maintenanceBps: t.maintenanceBps, lotDecimals: t.lotDecimals, markPriceUsd: m.priceUsd });
}

/** One row on a Phoenix market: fees, break-even, returns at `holdDays`, checks and grade. */
function hedgeRow(m: Market, ctx: RowContext, row: { spotCostBps: number; checkInputs: CheckInputs | null; holdDays: number }): SpotRow {
  const marketKey = historyKey(m.venue.id, m.symbol);
  const equity = m.asset.assetType === "stock" || m.asset.assetType === "etf";
  const dayAgo = ctx.dayAgoRates?.[marketKey];
  const flags: Flag[] = [];
  if (isThin(m)) flags.push("thinBook");
  if (dayAgo !== undefined && fundingFlipped(m.hourlyRate, dayAgo)) flags.push("fundingFlipped");
  if (equity && !ctx.usOpen) flags.push("marketClosed");

  const perpFeesBps = spotPerpFeesBps({ perpTakerFeeBps: m.venue.takerFeeBps, perpSpreadPercent: m.spreadPercent ?? 0, spotCostBps: 0 });
  const feesBps = perpFeesBps + row.spotCostBps;
  const capitalPerDollar = standardCapitalUsd(1);
  const average = ctx.averages?.[marketKey] ?? null;
  const avgHourlyRate = average?.hourlyRate ?? m.hourlyRate;
  const projected = rowReturn({ hourlyRate: avgHourlyRate, feesBps, stakingYield: null, capitalPerDollar }, row.holdDays);
  const days = breakEvenDays(bpsOfUsd(SPOT_PERP_SIZE_USD, feesBps), dailyEarnedUsd(SPOT_PERP_SIZE_USD, avgHourlyRate, null));
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    apr: m.apr,
    hourlyRate: m.hourlyRate,
    amountUsd: SPOT_PERP_SIZE_USD,
    tokenised: m.asset.kind === "rwa",
  });
  const history = ctx.weeks[marketKey] ?? null;
  const graded = gradeMarket({
    coingeckoFailed: failedChecks(checks),
    history,
    openInterestUsd: m.openInterestUsd,
    volume24hUsd: m.volume24hUsd,
    spreadPercent: m.spreadPercent,
    breakEvenDays: days,
    marketClosed: equity ? !ctx.usOpen : null,
  });
  return {
    key: marketKey,
    asset: pickAsset(m.asset),
    venue: { id: m.venue.id, name: m.venue.name },
    symbol: m.symbol,
    marketUrl: marketUrl(m.venue.id, m.symbol),
    hourlyRate: m.hourlyRate,
    apr: m.apr,
    avgHourlyRate,
    avgDays: average?.days ?? null,
    nextHourRate: m.hourlyRate,
    openInterestUsd: m.openInterestUsd,
    volume24hUsd: m.volume24hUsd,
    spreadPercent: m.spreadPercent,
    feesBps,
    stakingYield: null,
    capitalPerDollar,
    breakEvenDays: days,
    netApr: projected.netApr,
    // Capital per $1 is above 0 and the hold is fixed, so there is always a figure.
    returnOnCapital: projected.returnOnCapital ?? 0,
    checks,
    checkInputs: row.checkInputs,
    medianVenues: row.checkInputs?.median?.venues ?? null,
    lasting: lastingOf(checks.lasting, history),
    spotLiquidityUsd: row.checkInputs?.liquidityUsd ?? null,
    category: marketCategory(m.asset),
    status: graded.grade === null ? "building" : "graded",
    grade: graded.grade,
    failed: graded.failed,
    summary: gradeSummary(graded.grade, checkFacts(checks, history ? paidDays(history) : null)),
    flags,
    leverageLimits: rowLeverageLimits(m, ctx.leverageTiers),
    markPriceUsd: m.priceUsd,
    perpFeesBps,
  };
}

/**
 * One row per Phoenix market whose funding pays shorts and whose spot token
 * passes the Jupiter checks, however long its fees take to pay back, best
 * return on capital over EXAMPLE_HOLD_DAYS first. Fees, break-even and returns
 * don't depend on the amount: every cost and the funding scale with it.
 */
export function buildSpotRows(input: {
  markets: readonly Market[];
  weeks: Record<string, number[] | null>;
  /** Mean hourly funding over the last 7 days per history key (history.ts fundingAverage); absent: the yields use the current rate. */
  averages?: Record<string, FundingAverage>;
  quotes: Record<string, SpotQuote>;
  /** Solana mint of each asset's spot token, from CoinGecko. */
  spotMints: Record<string, string>;
  now: Date;
  /** Hourly funding rate per history key from the snapshot nearest 24 hours ago. */
  dayAgoRates?: Record<string, number>;
  /** CoinGecko check inputs per asset key (see src/lib/hedge-checks.ts). */
  checkInputs?: Record<string, CheckInputs>;
  /** Phoenix's leverage tiers per market (phoenix-sdk.ts phoenixLeverageTiers). */
  leverageTiers?: PhoenixLeverageTiers;
}): SpotRow[] {
  const ctx: RowContext = {
    weeks: input.weeks,
    averages: input.averages,
    dayAgoRates: input.dayAgoRates,
    usOpen: isUsStockMarketOpen(input.now),
    leverageTiers: input.leverageTiers,
  };
  const nowSeconds = input.now.getTime() / 1000;
  const rows: SpotRow[] = [];
  for (const m of input.markets) {
    if (m.venue.id !== SPOT_PERP_VENUE_ID || m.apr <= 0) continue;
    const quote = input.quotes[m.asset.key];
    if (!quote || !isSpotLegVerified(quote, input.spotMints[m.asset.key], nowSeconds)) continue;
    rows.push(hedgeRow(m, ctx, { spotCostBps: quote.costBps, checkInputs: input.checkInputs?.[m.asset.key] ?? null, holdDays: EXAMPLE_HOLD_DAYS }));
  }
  return rows.sort((a, b) => b.returnOnCapital - a.returnOnCapital || b.apr - a.apr);
}

/** "B: funding paid 6 of 7 days, exit liquidity $2.1M" or "Building history: exit liquidity $2.1M". */
export function gradeSummary(grade: Grade | null, facts: readonly string[]): string {
  const head = grade ?? "Building history";
  return facts.length ? `${head}: ${facts.join(", ")}` : head;
}

/** Overview's pick: the first coin (or TradFi market) in Earn's order, the best return over the example hold. */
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
