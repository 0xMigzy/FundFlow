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
import { loadWeeks } from "@/lib/history";
import type { CheckInputs } from "@/lib/hedge-checks";
import { otherVenueMarkets } from "@/lib/other-venues";
import { fetchPhoenixMarks, fetchSolanaFunding, withVenueFunding } from "@/lib/solana-funding";
import { loadDayAgo } from "@/lib/day-ago";
import { buildSpotRows, xstockCoinId, type SpotRow } from "@/lib/scanner-model";
import { loadSpotQuotes, type SpotQuote } from "@/lib/spot-quotes";
import { SOLANA_VENUE_IDS } from "@/lib/venues";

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
};

/** Joins CoinGecko tickers, coins, RWAs (with their xStocks token), mints and venue logos. */
export async function buildMarketData(tickers: readonly IntervalTicker[], fetchedAt: number): Promise<MarketData> {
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
  return { fetchedAt, markets, logos: venueLogos, spotMints, spotCoinIds };
}

/**
 * Markets on the Solana venues, refreshed every 2 minutes, with each venue's own
 * current rate; throws when CoinGecko fails. Phoenix and Backpack markets need
 * their funding interval stored by the cron.
 */
export async function getMarketData(): Promise<MarketData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const db = getDb();
  const [{ tickers, fetchedAt }, intervals, live] = await Promise.all([
    getSolanaPerpTickers(),
    db ? loadFundingIntervals(db).catch(missingTable(NO_INTERVALS)) : NO_INTERVALS,
    fetchSolanaFunding(),
  ]);
  return buildMarketData(withVenueFunding(withFundingIntervals(tickers, intervals), live), fetchedAt);
}

/**
 * The "Will it last" market median per Phoenix asset key: what the ranked
 * other venues pay shorts on the same coin (src/lib/benchmark.ts). Refreshed
 * every 2 minutes (other venues' CoinGecko rates every 10).
 */
export async function getMarketMedians(): Promise<Record<string, Benchmark>> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const db = getDb();
  const [solana, other, intervals] = await Promise.all([
    getMarketData(),
    getOtherPerpTickers(),
    db ? loadFundingIntervals(db).catch(missingTable(NO_INTERVALS)) : NO_INTERVALS,
  ]);
  const { markets, venues } = otherVenueMarkets({ solanaMarkets: solana.markets, tickers: other.tickers, intervals });
  return marketMedians(markets, venues);
}

/** Stored 7-day histories and spot quotes; empty when Turso isn't configured or the cron hasn't run. */
export async function getStored(): Promise<{
  weeks: Record<string, number[] | null>;
  quotes: Record<string, SpotQuote>;
  dayAgoRates: Record<string, number>;
}> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  const db = getDb();
  if (!db) return { weeks: {}, quotes: {}, dayAgoRates: {} };
  const nowSeconds = Math.floor(Date.now() / 1000);
  const currentHour = Math.floor(nowSeconds / HOUR) * HOUR;
  const [weeks, quotes, dayAgo] = await Promise.all([
    loadWeeks(db, currentHour).catch(missingTable({})),
    loadSpotQuotes(db).catch(missingTable({})),
    loadDayAgo(db, nowSeconds),
  ]);
  return { weeks, quotes, dayAgoRates: Object.fromEntries(Object.entries(dayAgo).map(([key, d]) => [key, d.hourlyRate])) };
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

/** A market whose checks are read: its asset, Phoenix symbol, the CoinGecko coin priced for the basis, and the mint whose exit liquidity counts. */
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
 * Earn's rows: Phoenix markets whose spot token passed the Jupiter checks and
 * that pay after fees, best return on capital first, with CoinGecko checks and grades.
 */
export async function getSpotRows(): Promise<SpotData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [data, stored, medians] = await Promise.all([
    getMarketData(),
    getStored(),
    getMarketMedians().catch(orEmpty("Market median", {} as Record<string, Benchmark>)),
  ]);
  const input = { markets: data.markets, spotMints: data.spotMints, ...stored, now: new Date() };
  const targets: CheckTarget[] = buildSpotRows(input).map((r) => ({
    key: r.asset.key,
    kind: r.asset.kind,
    symbol: r.symbol,
    coinId: data.spotCoinIds[r.asset.key] ?? null,
    mint: data.spotMints[r.asset.key] ?? null,
  }));
  const checkInputs = await loadCheckInputs(targets, medians);
  return {
    fetchedAt: data.fetchedAt,
    rows: buildSpotRows({ ...input, checkInputs }),
    logos: data.logos,
  };
}
