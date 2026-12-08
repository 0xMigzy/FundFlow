import "server-only";

import { cacheLife } from "next/cache";

import {
  getCategoryCoins,
  getCoins,
  getExchangeLogos,
  getRwas,
  getSolanaMints,
  getSolanaPerpTickers,
  type AssetInfo,
  type PerpTicker,
} from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import { toMarkets, type Market } from "@/lib/discover-model";
import { loadWeeks } from "@/lib/history";
import { snapshotNear } from "@/lib/snapshot-store";
import { buildSpotRows, xstockCoinId, type SpotRow } from "@/lib/scanner-model";
import { loadSpotQuotes, type SpotQuote } from "@/lib/spot-quotes";

const IDS_PER_REQUEST = 250;
const HOUR = 3600;
const DAY = 24 * HOUR;
/** How far the "24 hours ago" snapshot may be from exactly a day ago. */
const DAY_TOLERANCE = 2 * HOUR;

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
};

/** Joins CoinGecko tickers, coins, RWAs (with their xStocks token), mints and venue logos. */
export async function buildMarketData(tickers: readonly PerpTicker[], fetchedAt: number): Promise<MarketData> {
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
  const spotMints: Record<string, string> = {};
  for (const m of markets) {
    const coinId = m.asset.kind === "coin" ? m.asset.id : xstockCoinId(m.asset.symbol, xstocks);
    if (coinId && mints[coinId]) spotMints[m.asset.key] = mints[coinId];
  }
  return { fetchedAt, markets, logos, spotMints };
}

/** Markets on the Solana venues, refreshed every 2 minutes; throws when CoinGecko fails. */
export async function getMarketData(): Promise<MarketData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const { tickers, fetchedAt } = await getSolanaPerpTickers();
  return buildMarketData(tickers, fetchedAt);
}

/** Stored 7-day histories and spot quotes; empty when Turso isn't configured or the cron hasn't run. */
async function getStored(): Promise<{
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
    snapshotNear(db, nowSeconds - DAY, DAY_TOLERANCE).catch(missingTable(null)),
  ]);
  return { weeks, quotes, dayAgoRates: dayAgo?.rates ?? {} };
}

/** Tables only exist once the cron has run. */
function missingTable<T>(empty: T) {
  return (error: unknown): T => {
    if (error instanceof Error && error.message.includes("no such table")) return empty;
    throw error;
  };
}

export type SpotData = { fetchedAt: number; rows: SpotRow[]; logos: Record<string, string> };

/** Spot + perp rows with fees and grades. */
export async function getSpotRows(): Promise<SpotData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [data, stored] = await Promise.all([getMarketData(), getStored()]);
  return {
    fetchedAt: data.fetchedAt,
    rows: buildSpotRows({ markets: data.markets, ...stored, now: new Date() }),
    logos: data.logos,
  };
}
