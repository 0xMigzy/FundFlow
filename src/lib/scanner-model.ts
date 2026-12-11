// Pure functions behind Earn's hedge rows: standard (USDC margin) and
// efficient (a margin token from Phoenix's registry backs the short).
import type { Asset, Market } from "@/lib/overview-model";
import { MAX_MARGIN_PEG_GAP, marginOptionsFor } from "@/lib/efficient-option";
import { gradeMarket, LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD, type FailedCheck, type Grade } from "@/lib/grades";
import { checkFacts, failedChecks, hedgeChecks, NO_CHECK_INPUTS, type CheckInputs, type HedgeChecks, type MarginPeg } from "@/lib/hedge-checks";
import type { HedgeRowFigures, MarginOption } from "@/lib/hedge-row";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyEarnedUsd,
  efficientCapitalUsd,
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
import { historyKey, marketUrl, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID, type VenueId } from "@/lib/venues";

/** Market data older than this shows "Data delayed". */
export const DATA_DELAYED_AFTER_MS = 5 * 60_000;

export function isDataDelayed(fetchedAtMs: number, nowMs: number): boolean {
  return nowMs - fetchedAtMs > DATA_DELAYED_AFTER_MS;
}

export type Flag = "thinBook" | "fundingFlipped" | "marketClosed";

export type ScannerAsset = Pick<Asset, "key" | "kind" | "symbol" | "name" | "image">;
export type ScannerVenue = { id: VenueId; name: string };

/**
 * One hedge on a Phoenix market. `hourlyRate`, `feesBps`, `stakingYield` and
 * `capitalPerDollar` are what any hold's return is recomputed from (math.ts
 * rowReturn); `netApr` and `returnOnCapital` are that over the example hold
 * (earn-view.ts EXAMPLE_HOLD_DAYS), negative when the fees take longer.
 */
export type SpotRow = HedgeRowFigures & {
  /** The market's history key; an efficient row's adds ":<token>". */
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
  /** All hedge costs in bps of the amount: Phoenix taker fee twice, its spread, the Jupiter round trip (of the margin token, for an efficient row). */
  feesBps: number;
  /** Days of funding (and staking) that pay back the fees, whatever the hold; null when the hedge doesn't earn. */
  breakEvenDays: number | null;
  /** Funding after fees plus staking, yearly, on the hedge size, at the row's hold. */
  netApr: number;
  /** Net yearly return on everything the hedge ties up (capitalPerDollar per $1), at the row's hold. */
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
  /** Phoenix's live leverage limits for this market (tiers in dollars at the mark); null when Phoenix doesn't publish them. */
  leverageLimits: LeverageLimits | null;
  /** Phoenix's price for the market, from its ticker; null when unknown. */
  markPriceUsd: number | null;
  /** Phoenix's part of the fees in bps: taker fee twice and the spread (no spot cost). */
  perpFeesBps: number;
  /** The market coin's verified Jupiter round trip with USDC (the standard hedge's spot cost), bps; null without a verified quote. */
  usdcSpotCostBps: number | null;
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
  dayAgoRates?: Record<string, number>;
  usOpen: boolean;
  leverageTiers?: PhoenixLeverageTiers;
};

function rowLeverageLimits(m: Market, tiers: PhoenixLeverageTiers | undefined): LeverageLimits | null {
  const t = tiers?.[m.symbol.toUpperCase()];
  if (!t || m.priceUsd === null) return null;
  return leverageLimitsFrom({ tiers: t.leverageTiers, maintenanceBps: t.maintenanceBps, lotDecimals: t.lotDecimals, markPriceUsd: m.priceUsd });
}

/** One row on a Phoenix market: fees, break-even, returns at `holdDays` (staking included), checks and grade. */
function hedgeRow(
  m: Market,
  ctx: RowContext,
  row: {
    key: string;
    spotCostBps: number;
    usdcSpotCostBps: number | null;
    checkInputs: CheckInputs | null;
    marginPeg: MarginPeg | null;
    figures: HedgeRowFigures;
    holdDays: number;
  }
): SpotRow {
  const marketKey = historyKey(m.venue.id, m.symbol);
  const equity = m.asset.assetType === "stock" || m.asset.assetType === "etf";
  const dayAgo = ctx.dayAgoRates?.[marketKey];
  const flags: Flag[] = [];
  if (isThin(m)) flags.push("thinBook");
  if (dayAgo !== undefined && fundingFlipped(m.hourlyRate, dayAgo)) flags.push("fundingFlipped");
  if (equity && !ctx.usOpen) flags.push("marketClosed");

  const perpFeesBps = spotPerpFeesBps({ perpTakerFeeBps: m.venue.takerFeeBps, perpSpreadPercent: m.spreadPercent ?? 0, spotCostBps: 0 });
  const feesBps = perpFeesBps + row.spotCostBps;
  const { stakingYield, capitalPerDollar } = row.figures;
  const projected = rowReturn({ hourlyRate: m.hourlyRate, feesBps, stakingYield, capitalPerDollar }, row.holdDays);
  const days = breakEvenDays(bpsOfUsd(SPOT_PERP_SIZE_USD, feesBps), dailyEarnedUsd(SPOT_PERP_SIZE_USD, m.hourlyRate, stakingYield));
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    apr: m.apr,
    hourlyRate: m.hourlyRate,
    amountUsd: SPOT_PERP_SIZE_USD,
    tokenised: m.asset.kind === "rwa" && row.figures.kind === "standard",
    marginPeg: row.marginPeg,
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
    key: row.key,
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
    // Capital per $1 is above 0 and the hold is fixed, so there is always a figure.
    returnOnCapital: projected.returnOnCapital ?? 0,
    checks,
    checkInputs: row.checkInputs,
    status: graded.grade === null ? "building" : "graded",
    grade: graded.grade,
    failed: graded.failed,
    summary: gradeSummary(graded.grade, checkFacts(checks, history ? paidDays(history) : null)),
    flags,
    leverageLimits: rowLeverageLimits(m, ctx.leverageTiers),
    markPriceUsd: m.priceUsd,
    perpFeesBps,
    usdcSpotCostBps: row.usdcSpotCostBps,
    ...row.figures,
  };
}

/**
 * Standard hedges (USDC margin): one row per Phoenix market whose funding pays
 * shorts and whose spot token passes the Jupiter checks, however long its fees
 * take to pay back, best return on capital over EXAMPLE_HOLD_DAYS first. Fees,
 * break-even and returns don't depend on the amount: every cost and the
 * funding scale with it. Each row carries the margin tokens its perp takes,
 * for the dialog's margin choice.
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
  /** Every margin token Phoenix's registry maps to a perp (src/lib/efficient-option.ts marginOption). */
  marginOptions?: readonly MarginOption[];
  /** Phoenix's leverage tiers per market (phoenix-sdk.ts phoenixLeverageTiers). */
  leverageTiers?: PhoenixLeverageTiers;
}): SpotRow[] {
  const ctx: RowContext = { weeks: input.weeks, dayAgoRates: input.dayAgoRates, usOpen: isUsStockMarketOpen(input.now), leverageTiers: input.leverageTiers };
  const nowSeconds = input.now.getTime() / 1000;
  const rows: SpotRow[] = [];
  for (const m of input.markets) {
    if (m.venue.id !== SPOT_PERP_VENUE_ID || m.apr <= 0) continue;
    const quote = input.quotes[m.asset.key];
    if (!quote || !isSpotLegVerified(quote, input.spotMints[m.asset.key], nowSeconds)) continue;
    const row = hedgeRow(m, ctx, {
      key: historyKey(m.venue.id, m.symbol),
      spotCostBps: quote.costBps,
      usdcSpotCostBps: quote.costBps,
      checkInputs: input.checkInputs?.[m.asset.key] ?? null,
      marginPeg: null,
      holdDays: EXAMPLE_HOLD_DAYS,
      figures: {
        margin: "USDC",
        kind: "standard",
        stakingYield: null,
        capitalPerDollar: standardCapitalUsd(1),
        marginOption: null,
        marginOptions: marginOptionsFor(input.marginOptions ?? [], m.symbol),
      },
    });
    rows.push(row);
  }
  return rows.sort((a, b) => b.returnOnCapital - a.returnOnCapital || b.apr - a.apr);
}

/**
 * Efficient hedges: for each margin option with a Jupiter quote whose market's
 * funding pays shorts, one row on the Phoenix market it backs. Fees are
 * Phoenix's (taker twice, spread) plus a $1,000 Jupiter round trip of the
 * margin token. The checks read the market's coin (will it last, entry basis
 * against its CoinGecko price) and the margin token (exit liquidity, peg).
 * Best return on capital over EXAMPLE_HOLD_DAYS first.
 */
export function buildEfficientRows(input: {
  markets: readonly Market[];
  weeks: Record<string, number[] | null>;
  now: Date;
  dayAgoRates?: Record<string, number>;
  marginOptions: readonly MarginOption[];
  /** CoinGecko check inputs per asset key: the market median, Phoenix's mark and the coin's price. */
  checkInputs?: Record<string, CheckInputs>;
  /** The market coins' Jupiter quotes and mints, for each row's standard spot cost (usdcSpotCostBps). */
  quotes?: Record<string, SpotQuote>;
  spotMints?: Record<string, string>;
  leverageTiers?: PhoenixLeverageTiers;
}): SpotRow[] {
  const ctx: RowContext = { weeks: input.weeks, dayAgoRates: input.dayAgoRates, usOpen: isUsStockMarketOpen(input.now), leverageTiers: input.leverageTiers };
  const nowSeconds = input.now.getTime() / 1000;
  const rows: SpotRow[] = [];
  for (const option of input.marginOptions) {
    if (option.spotCostBps === null) continue;
    const m = input.markets.find((x) => x.venue.id === SPOT_PERP_VENUE_ID && x.symbol.toUpperCase() === option.perpSymbol);
    if (!m || m.apr <= 0) continue;
    const quote = input.quotes?.[m.asset.key];
    rows.push(
      hedgeRow(m, ctx, {
        key: `${historyKey(m.venue.id, m.symbol)}:${option.token}`,
        spotCostBps: option.spotCostBps,
        usdcSpotCostBps: quote && isSpotLegVerified(quote, input.spotMints?.[m.asset.key], nowSeconds) ? quote.costBps : null,
        checkInputs: { ...(input.checkInputs?.[m.asset.key] ?? NO_CHECK_INPUTS), liquidityUsd: option.exitLiquidityUsd, rwaUsd: null },
        marginPeg: option.peg && { symbol: option.token, limit: MAX_MARGIN_PEG_GAP, ...option.peg },
        holdDays: EXAMPLE_HOLD_DAYS,
        figures: {
          margin: option.token,
          kind: option.kind,
          stakingYield: option.kind === "staked" ? option.stakingYield : null,
          capitalPerDollar: efficientCapitalUsd(1, option.discountBps),
          marginOption: option,
          marginOptions: marginOptionsFor(input.marginOptions, option.perpSymbol),
        },
      })
    );
  }
  return rows.sort((a, b) => b.returnOnCapital - a.returnOnCapital || b.netApr - a.netApr);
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
