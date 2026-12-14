import "server-only";

import { cacheLife } from "next/cache";

import { marketMedians, type Benchmark } from "@/lib/benchmark";
import {
  getCategoryCoins,
  getCheckPrices,
  getExitLiquidityUsd,
  getRwaPrices,
  getCoins,
  getExchangeLogos,
  getOtherPerpTickers,
  getRwas,
  getSolanaMints,
  getSolanaPerpTickers,
  type AssetInfo,
} from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import { toMarkets, type Market } from "@/lib/overview-model";
import { loadFundingIntervals, NO_INTERVALS, withFundingIntervals, type IntervalTicker } from "@/lib/funding-intervals";
import { chartStartSeconds, dailyFunding, fetchVenueHistory, latestHours, loadWeekStats, type FundingAverage, type FundingHistory } from "@/lib/history";
import { getJupiterTokens, jupiterBuyQuote } from "@/lib/jupiter";
import type { EarnData, SourceFreshness } from "@/lib/earn-view";
import type { CheckInputs } from "@/lib/hedge-checks";
import { otherVenueMarkets } from "@/lib/other-venues";
import { phoenixLeverageTiers } from "@/lib/phoenix-sdk";
import { fetchPhoenixMarks, fetchSolanaFunding, liveRateKey, withVenueFunding, type SolanaFunding } from "@/lib/solana-funding";
import { loadDayAgo } from "@/lib/day-ago";
import { buildSpotRows, xstockCoinId, type PhoenixLeverageTiers, type SpotRow } from "@/lib/scanner-model";
import { loadSpotQuotes, type SpotQuote } from "@/lib/spot-quotes";
import { historyKey, SOLANA_VENUE_IDS, SPOT_PERP_VENUE_ID, type VenueId } from "@/lib/venues";

const IDS_PER_REQUEST = 250;
const HOUR = 3600;

async function coinInfo(ids: string[]): Promise<Record<string, AssetInfo>> {
  const sorted = [...new Set(ids)].sort();
  const chunks: string[][] = [];
  for (let i = 0; i < sorted.length; i += IDS_PER_REQUEST) chunks.push(sorted.slice(i, i + IDS_PER_REQUEST));
  return Object.assign({}, ...(await Promise.all(chunks.map((c) => getCoins(c)))));
}

export type MarketData = {
  fetchedAt: number;
  markets: Market[];
  /** Logo URL per venue id. */
  logos: Record<string, string>;
  /** Solana token Jupiter swaps for the spot leg, per asset key. */
  spotMints: Record<string, string>;
  /** CoinGecko coin id of that token (the coin, or a stock's xStocks token), per asset key. */
  spotCoinIds: Record<string, string>;
  /** Unix ms when each Solana venue's own funding API last answered; absent when it didn't. */
  venueFetchedAt: Partial<Record<VenueId, number>>;
  /** historyKey(venue, symbol) of markets whose current rate came from the venue's own API (the rest are CoinGecko's). */
  venueRated: string[];
};

/** Joins CoinGecko tickers, coins, RWAs (with their xStocks token), mints and venue logos; `live` is what the Solana venues' own APIs answered. */
export async function buildMarketData(tickers: readonly IntervalTicker[], fetchedAt: number, live: SolanaFunding): Promise<MarketData> {
  const coinIds = tickers.flatMap((t) => (t.coinId ? [t.coinId] : []));
  const rwaIds = [...new Set(tickers.flatMap((t) => (t.rwaId ? [t.rwaId] : [])))].sort();
  const [coins, rwas, logos, mints, xstocks] = await Promise.all([
    coinInfo(coinIds),
    getRwas(rwaIds),
    getExchangeLogos(),
    getSolanaMints(),
    getCategoryCoins("xstocks-ecosystem").catch((error) => {
      console.error("xStocks list unavailable:", error);
      return [];
    }),
  ]);
  const markets = toMarkets(tickers, coins, rwas);
  // Only the venues FundFlow scans: CoinGecko returns every derivatives exchange's logo.
  const venueLogos = Object.fromEntries(SOLANA_VENUE_IDS.flatMap((id) => (logos[id] ? [[id, logos[id]]] : [])));
  const spotMints: Record<string, string> = {};
  const spotCoinIds: Record<string, string> = {};
  for (const m of markets) {
    const coinId = m.asset.kind === "coin" ? m.asset.id : xstockCoinId(m.asset.symbol, xstocks);
    if (coinId && mints[coinId]) {
      spotMints[m.asset.key] = mints[coinId];
      spotCoinIds[m.asset.key] = coinId;
    }
  }
  const venueRated = tickers.flatMap((t) =>
    live.rates[t.venueId as VenueId]?.[liveRateKey(t.symbol)] === undefined ? [] : [historyKey(t.venueId, t.symbol)]
  );
  return { fetchedAt, markets, logos: venueLogos, spotMints, spotCoinIds, venueFetchedAt: live.fetchedAt, venueRated };
}

/**
 * Market data's lifetime: CoinGecko updates /derivatives every 30 seconds on
 * every plan, and the four Solana venues' ~310 perps take two 250-ticker pages
 * (read one after the other), so a refresh is two CoinGecko calls plus the
 * venues' own funding (free APIs): at most 4 calls a minute per server instance
 * (~173,000 a month if refreshed nonstop) against the plan's 500 a minute and
 * 500,000 a month; the other venues' 10-minute refresh adds ~225,000.
 */
// expire 240: the shared cache (cache-handlers/turso.mjs) serves an entry until it expires while a fresh one builds,
// so a first visit after a quiet spell never gets prices older than 4 minutes: inside freshnessOf's 5-minute stale
// window, so Overview never judges served data stale (it used to serve up to 10 minutes, and Overview then skipped
// Cash & carry while Scan's next poll showed it live).
const MARKET_CACHE = { stale: 30, revalidate: 30, expire: 240 };

/**
 * Markets on the Solana venues, refreshed every 30 seconds, with each venue's
 * own current rate; throws when CoinGecko fails. Phoenix and Backpack markets
 * need their funding interval stored by the cron.
 */
export async function getMarketData(): Promise<MarketData> {
  "use cache";
  cacheLife(MARKET_CACHE);
  const db = getDb();
  const [{ tickers, fetchedAt }, intervals, live] = await Promise.all([
    getSolanaPerpTickers(),
    db ? loadFundingIntervals(db).catch(missingTable(NO_INTERVALS)) : NO_INTERVALS,
    fetchSolanaFunding(),
  ]);
  return buildMarketData(withVenueFunding(withFundingIntervals(tickers, intervals), live.rates), fetchedAt, live);
}

/**
 * The "Will it last" market median per Phoenix asset key: what the ranked
 * other venues pay shorts on the same coin (src/lib/benchmark.ts). Refreshed
 * every 2 minutes (other venues' CoinGecko rates every 10).
 */
export async function getMarketMedians(): Promise<Record<string, Benchmark>> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 900 });
  const db = getDb();
  const [solana, other, intervals] = await Promise.all([
    getMarketData(),
    getOtherPerpTickers(),
    db ? loadFundingIntervals(db).catch(missingTable(NO_INTERVALS)) : NO_INTERVALS,
  ]);
  const { markets, venues } = otherVenueMarkets({ solanaMarkets: solana.markets, tickers: other.tickers, intervals });
  return marketMedians(markets, venues);
}

/**
 * Stored 7-day histories, each Phoenix market's mean hourly funding over them
 * (Earn's yield basis), spot quotes, and the newest stored Phoenix funding
 * hour (unix seconds; null before any); empty when Turso isn't configured or
 * the cron hasn't run. The hourly cron writes them, so 5 minutes is plenty.
 */
export async function getStored(): Promise<{
  weeks: Record<string, number[] | null>;
  averages: Record<string, FundingAverage>;
  quotes: Record<string, SpotQuote>;
  dayAgoRates: Record<string, number>;
  latestHistoryHour: number | null;
}> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  const db = getDb();
  if (!db) return { weeks: {}, averages: {}, quotes: {}, dayAgoRates: {}, latestHistoryHour: null };
  const nowSeconds = Math.floor(Date.now() / 1000);
  const currentHour = Math.floor(nowSeconds / HOUR) * HOUR;
  const [{ weeks, averages }, quotes, dayAgo, latest] = await Promise.all([
    loadWeekStats(db, currentHour).catch(missingTable({ weeks: {}, averages: {} })),
    loadSpotQuotes(db).catch(missingTable({})),
    loadDayAgo(db, nowSeconds),
    latestHours(db).catch(missingTable({} as Record<string, number>)),
  ]);
  const phoenixPrefix = historyKey(SPOT_PERP_VENUE_ID, "");
  const phoenixHours = Object.entries(latest).flatMap(([key, hour]) => (key.startsWith(phoenixPrefix) ? [hour] : []));
  return {
    weeks,
    averages: Object.fromEntries(Object.entries(averages).filter(([key]) => key.startsWith(phoenixPrefix))),
    quotes,
    dayAgoRates: Object.fromEntries(Object.entries(dayAgo).map(([key, d]) => [key, d.hourlyRate])),
    latestHistoryHour: phoenixHours.length ? Math.max(...phoenixHours) : null,
  };
}

/** Tables only exist once the cron has run. */
function missingTable<T>(empty: T) {
  return (error: unknown): T => {
    if (error instanceof Error && error.message.includes("no such table")) return empty;
    throw error;
  };
}

export type SpotData = {
  fetchedAt: number;
  /** When each source behind the rows last updated (src/lib/earn-view.ts). */
  freshness: SourceFreshness;
  /** Hedges on Phoenix markets whose funding pays shorts, ranked over EXAMPLE_HOLD_DAYS. */
  rows: SpotRow[];
  logos: Record<string, string>;
};

/** Phoenix's mark prices for the entry-basis check, refreshed every 10 minutes. */
async function getPhoenixMarks(): Promise<Record<string, number>> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  return fetchPhoenixMarks();
}

const orEmpty = <T,>(what: string, empty: T) => (error: unknown): T => {
  console.error(`${what} unavailable:`, error instanceof Error ? error.message : error);
  return empty;
};

/** A market whose checks are read: its asset, Phoenix symbol, the CoinGecko coin priced for the basis, and the spot mint whose exit liquidity counts. */
type CheckTarget = { key: string; kind: "coin" | "rwa"; symbol: string; coinId: string | null; mint: string | null };

/** The CoinGecko checks' inputs for these markets (each cached 10 minutes); a source that fails leaves its check out. */
async function loadCheckInputs(targets: readonly CheckTarget[], medians: Record<string, Benchmark>): Promise<Record<string, CheckInputs>> {
  const coinIds = [...new Set(targets.flatMap((t) => (t.coinId ? [t.coinId] : [])))];
  const rwaIds = targets.filter((t) => t.kind === "rwa").map((t) => t.key.slice("rwa:".length));
  const [marks, prices, rwaPrices, liquidity] = await Promise.all([
    getPhoenixMarks().catch(orEmpty("Phoenix marks", {} as Record<string, number>)),
    getCheckPrices(coinIds).catch(orEmpty("CoinGecko spot prices", {} as Record<string, number>)),
    getRwaPrices(rwaIds).catch(orEmpty("CoinGecko RWA prices", {} as Record<string, number>)),
    Promise.all(targets.map((t) => (t.mint ? getExitLiquidityUsd(t.mint).catch(orEmpty(`Exit liquidity for ${t.key}`, null)) : null))),
  ]);
  return Object.fromEntries(
    targets.map((t, i) => [
      t.key,
      {
        median: medians[t.key] ?? null,
        liquidityUsd: liquidity[i],
        markUsd: marks[t.symbol.toUpperCase()] ?? null,
        spotUsd: t.coinId ? (prices[t.coinId] ?? null) : null,
        rwaUsd: t.kind === "rwa" ? (rwaPrices[t.key.slice("rwa:".length)] ?? null) : null,
      },
    ])
  );
}

/**
 * Earn's rows: hedges on Phoenix markets that pay shorts and whose spot token
 * passed the Jupiter checks, with CoinGecko checks and grades. Refreshed every
 * 30 seconds with the market data; each slower source keeps its own cache
 * (stored data 5 minutes, checks 10).
 */
export async function getSpotRows(): Promise<SpotData> {
  "use cache";
  cacheLife(MARKET_CACHE);
  const [data, stored, medians, leverageTiers] = await Promise.all([
    getMarketData(),
    getStored(),
    getMarketMedians().catch(orEmpty("Market median", {} as Record<string, Benchmark>)),
    phoenixLeverageTiers().catch(orEmpty("Phoenix leverage tiers", {} as PhoenixLeverageTiers)),
  ]);
  const { latestHistoryHour, ...storedRows } = stored;
  const input = { markets: data.markets, spotMints: data.spotMints, ...storedRows, now: new Date() };
  const targets: CheckTarget[] = buildSpotRows(input).map((r) => ({
    key: r.asset.key,
    kind: r.asset.kind,
    symbol: r.symbol,
    coinId: data.spotCoinIds[r.asset.key] ?? null,
    mint: data.spotMints[r.asset.key] ?? null,
  }));
  const checkInputs = await loadCheckInputs(targets, medians);
  const rows = buildSpotRows({ ...input, checkInputs, leverageTiers });
  // The Jupiter round trips priced into the rows' fees.
  const quoteTimes = rows.flatMap((r) => (stored.quotes[r.asset.key] ? [stored.quotes[r.asset.key].quotedAt * 1000] : []));
  return {
    fetchedAt: data.fetchedAt,
    freshness: {
      market: data.fetchedAt,
      quotes: quoteTimes.length ? Math.min(...quoteTimes) : null,
      history: latestHistoryHour === null ? null : latestHistoryHour * 1000,
    },
    rows,
    logos: data.logos,
  };
}

/** GET /api/earn's body: Earn's rows and when each source behind them last updated. Throws when the market data fails. */
export async function getEarnData(): Promise<EarnData> {
  const { fetchedAt, rows, freshness } = await getSpotRows();
  return { fetchedAt, rows, freshness };
}

/** The Phoenix market FundFlow lists under `symbol` (case-insensitive) and its spot token's mint (null without one); null for a market it doesn't list. */
async function listedPhoenixMarket(symbol: string): Promise<{ market: Market; mint: string | null } | null> {
  const { markets, spotMints } = await getMarketData();
  const wanted = symbol.toUpperCase();
  const market = markets.find((m) => m.venue.id === SPOT_PERP_VENUE_ID && m.symbol.toUpperCase() === wanted);
  return market ? { market, mint: spotMints[market.asset.key] ?? null } : null;
}

/** A Phoenix market's last CHART_DAYS UTC days of funding, straight from Phoenix's funding history (it serves the whole range). Refreshed every 10 minutes. */
async function phoenixDailyFunding(symbol: string, intervalHours: number): Promise<FundingHistory> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  const nowSeconds = Math.floor(Date.now() / 1000);
  const points = await fetchVenueHistory(SPOT_PERP_VENUE_ID, symbol, chartStartSeconds(nowSeconds), intervalHours);
  return dailyFunding(symbol, points, nowSeconds);
}

/** GET /api/funding-history's body for a Phoenix market; null when FundFlow doesn't list `symbol` on Phoenix. Throws when Phoenix or the market data fails. */
export async function getFundingHistory(symbol: string): Promise<FundingHistory | null> {
  const listed = await listedPhoenixMarket(symbol);
  return listed && phoenixDailyFunding(listed.market.symbol, listed.market.intervalHours);
}

/** GET /api/quote's body: what a USDC amount buys of a market's spot token on Jupiter. */
export type SpotBuyQuote = {
  /** Fraction (0.001 = 0.1%); null when Jupiter gives none. */
  priceImpactPct: number | null;
  /** Raw token units. */
  tokensOut: string;
  decimals: number;
  /** Unix ms. */
  quotedAt: number;
};

/** The token's decimals from Jupiter's listing; they never change. */
async function tokenDecimals(mint: string): Promise<number> {
  "use cache";
  cacheLife("days");
  const token = (await getJupiterTokens([mint])).get(mint);
  if (!token) throw new Error(`Jupiter doesn't list ${mint}`);
  return token.decimals;
}

/** A keyless Jupiter quote, cached 20 seconds per mint and whole-dollar amount. */
async function buyQuote(mint: string, amountUsd: number): Promise<SpotBuyQuote> {
  "use cache";
  cacheLife({ stale: 20, revalidate: 20, expire: 60 });
  const [quote, decimals] = await Promise.all([jupiterBuyQuote(mint, amountUsd), tokenDecimals(mint)]);
  return { ...quote, decimals, quotedAt: Date.now() };
}

/**
 * What `amountUsd` (whole dollars) of USDC buys of a Phoenix market's spot
 * token on Jupiter; null when FundFlow doesn't list `symbol` on Phoenix with a
 * Solana spot token. Throws when Jupiter or the market data fails.
 */
export async function getSpotBuyQuote(symbol: string, amountUsd: number): Promise<SpotBuyQuote | null> {
  const mint = (await listedPhoenixMarket(symbol))?.mint;
  return mint ? buyQuote(mint, amountUsd) : null;
}
