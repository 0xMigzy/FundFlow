import "server-only";

import { cacheLife } from "next/cache";

import { marketMedians } from "@/lib/benchmark";
import {
  getCategoryCoins,
  getCheckPrices,
  getExitLiquidityUsd,
  getPriceHistory,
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
import { toMarkets, type Market } from "@/lib/discover-model";
import { loadFundingIntervals, NO_INTERVALS, withFundingIntervals, type IntervalTicker } from "@/lib/funding-intervals";
import { loadFundingWeeks } from "@/lib/funding-weeks";
import { loadHistorySlots, loadWeeks } from "@/lib/history";
import { buildPairData, type PairData } from "@/lib/pair-data";
import { EFFICIENT_HEDGE_ENABLED, EFFICIENT_MARGIN_TOKENS } from "@/lib/efficient-hedge-config";
import { defaultMarginOption, efficientOption, STAKING_YIELD_DAYS, stakingYieldFromHistory, type EfficientOption } from "@/lib/efficient-option";
import type { CheckInputs } from "@/lib/hedge-checks";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import { fetchStakePoolRate, STAKE_POOLS } from "@/lib/stake-pool";
import { fetchPhoenixMarks, fetchSolanaFunding, withVenueFunding } from "@/lib/solana-funding";
import { snapshotNear } from "@/lib/snapshot-store";
import { buildSpotRows, xstockCoinId, type SpotRow } from "@/lib/scanner-model";
import { loadSpotQuotes, type SpotQuote } from "@/lib/spot-quotes";
import { SOLANA_VENUE_IDS } from "@/lib/venues";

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
 * Perp + perp: every market on the 33 venues that can pair with a Solana
 * venue's market, the candidate pairs with their spread history, and each
 * venue's status. Refreshed every 2 minutes (other venues' CoinGecko rates every 10).
 */
export async function getPairData(): Promise<PairData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const db = getDb();
  const currentHour = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  const [solana, other, intervals, logos, slots, weeks] = await Promise.all([
    getMarketData(),
    getOtherPerpTickers(),
    db ? loadFundingIntervals(db).catch(missingTable(NO_INTERVALS)) : NO_INTERVALS,
    getExchangeLogos(),
    db ? loadHistorySlots(db, currentHour).catch(missingTable({})) : {},
    db ? loadFundingWeeks(db, currentHour).catch(missingTable({})) : {},
  ]);
  return buildPairData({
    solanaMarkets: solana.markets,
    fetchedAt: solana.fetchedAt,
    otherTickers: other.tickers,
    otherFetchedAt: other.fetchedAt,
    intervals,
    logos,
    weeks: { ...slots, ...weeks },
    now: new Date(),
  });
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
  return { weeks, quotes, dayAgoRates: dayAgo?.hourlyRates ?? {} };
}

/** Tables only exist once the cron has run. */
function missingTable<T>(empty: T) {
  return (error: unknown): T => {
    if (error instanceof Error && error.message.includes("no such table")) return empty;
    throw error;
  };
}

export type SpotData = { fetchedAt: number; rows: SpotRow[]; logos: Record<string, string> };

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

/** The CoinGecko checks' inputs for these assets (each cached 10 minutes); a source that fails leaves its check out. */
async function loadCheckInputs(
  rows: readonly SpotRow[],
  data: MarketData,
  pairs: PairData | null
): Promise<Record<string, CheckInputs>> {
  const keys = rows.map((r) => r.asset.key);
  const coinIds = [...new Set(keys.flatMap((k) => (data.spotCoinIds[k] ? [data.spotCoinIds[k]] : [])))];
  const rwaIds = keys.filter((k) => k.startsWith("rwa:")).map((k) => k.slice("rwa:".length));
  const [marks, prices, rwaPrices, liquidity] = await Promise.all([
    getPhoenixMarks().catch(orEmpty("Phoenix marks", {} as Record<string, number>)),
    getCheckPrices(coinIds).catch(orEmpty("CoinGecko spot prices", {} as Record<string, number>)),
    getRwaPrices(rwaIds).catch(orEmpty("CoinGecko RWA prices", {} as Record<string, number>)),
    Promise.all(
      keys.map((k) => (data.spotMints[k] ? getExitLiquidityUsd(data.spotMints[k]).catch(orEmpty(`Exit liquidity for ${k}`, null)) : null))
    ),
  ]);
  const medians = pairs ? marketMedians(pairs.universe.markets, pairs.venues) : {};
  return Object.fromEntries(
    rows.map((r, i) => {
      const coinId = data.spotCoinIds[r.asset.key];
      return [
        r.asset.key,
        {
          median: medians[r.asset.key] ?? null,
          liquidityUsd: liquidity[i],
          markUsd: marks[r.symbol.toUpperCase()] ?? null,
          spotUsd: coinId ? (prices[coinId] ?? null) : null,
          rwaUsd: r.asset.kind === "rwa" ? (rwaPrices[r.asset.key.slice("rwa:".length)] ?? null) : null,
        },
      ];
    })
  );
}

/**
 * The efficient hedge each row offers, from Phoenix's live collateral registry
 * (switched-on tokens only) with the stake pool's rate and CoinGecko's staking
 * yield, peg and exit liquidity; a source that fails leaves its figure out.
 */
async function loadEfficientOptions(rows: readonly SpotRow[], data: MarketData): Promise<Record<string, EfficientOption>> {
  const registry = await fetchCollateralAssets().catch(orEmpty("Phoenix collateral registry", []));
  const tokens = registry.filter((a) => EFFICIENT_MARGIN_TOKENS.includes(a.symbol) && a.isActive && a.mint);
  if (tokens.length === 0) return {};
  const mints = await getSolanaMints().catch(orEmpty("CoinGecko mints", {} as Record<string, string>));
  const coinByMint = Object.fromEntries(Object.entries(mints).map(([coinId, mint]) => [mint, coinId]));
  const out: Record<string, EfficientOption> = {};
  const optionFor = async (token: (typeof tokens)[number], row: SpotRow): Promise<EfficientOption | null> => {
    const underlyingId = data.spotCoinIds[row.asset.key];
    if (!token.mint || !underlyingId) return null;
    const tokenId = coinByMint[token.mint];
    const staked = Boolean(STAKE_POOLS[token.symbol]);
    const [rate, history, prices, liquidity] = await Promise.all([
      staked ? fetchStakePoolRate(token.symbol).catch(orEmpty(`${token.symbol} stake pool`, null)) : null,
      tokenId && staked
        ? Promise.all([getPriceHistory(tokenId, STAKING_YIELD_DAYS), getPriceHistory(underlyingId, STAKING_YIELD_DAYS)]).catch(
            orEmpty(`${token.symbol} price history`, null)
          )
        : null,
      tokenId ? getCheckPrices([tokenId, underlyingId]).catch(orEmpty(`${token.symbol} price`, {} as Record<string, number>)) : {},
      getExitLiquidityUsd(token.mint).catch(orEmpty(`${token.symbol} exit liquidity`, null)),
    ]);
    const priced = prices as Record<string, number>;
    return efficientOption(token, {
      exchangeRate: rate,
      stakingYield: history ? stakingYieldFromHistory(history[0], history[1]) : null,
      tokenUsd: tokenId ? (priced[tokenId] ?? null) : null,
      underlyingUsd: priced[underlyingId] ?? null,
      exitLiquidityUsd: liquidity,
    });
  };
  await Promise.all(
    rows.map(async (row) => {
      const options = await Promise.all(tokens.filter((t) => t.perpSymbol === row.symbol).map((t) => optionFor(t, row)));
      const best = defaultMarginOption(options.filter((o): o is EfficientOption => o !== null));
      if (best) out[row.key] = best;
    })
  );
  return out;
}

/** Spot + perp rows: Phoenix markets whose spot token passed the Jupiter checks, with fees, CoinGecko checks and grades. */
export async function getSpotRows(): Promise<SpotData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [data, stored, pairs] = await Promise.all([getMarketData(), getStored(), getPairData().catch(orEmpty("Market median", null))]);
  const input = { markets: data.markets, spotMints: data.spotMints, ...stored, now: new Date() };
  const first = buildSpotRows(input);
  const [checkInputs, efficient] = await Promise.all([
    loadCheckInputs(first, data, pairs),
    EFFICIENT_HEDGE_ENABLED ? loadEfficientOptions(first, data) : ({} as Record<string, EfficientOption>),
  ]);
  const rows = buildSpotRows({ ...input, checkInputs }).map((r) => (efficient[r.key] ? { ...r, efficient: efficient[r.key] } : r));
  return { fetchedAt: data.fetchedAt, rows, logos: data.logos };
}
