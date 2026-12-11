import "server-only";

import { cacheLife } from "next/cache";

import { marketMedians, type Benchmark } from "@/lib/benchmark";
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
import { toMarkets, type Market } from "@/lib/overview-model";
import { loadFundingIntervals, NO_INTERVALS, withFundingIntervals, type IntervalTicker } from "@/lib/funding-intervals";
import { latestHours, loadWeeks } from "@/lib/history";
import { isMarginBuildable } from "@/lib/efficient-hedge-config";
import {
  marginKind,
  marginOption,
  marginQuoteKey,
  marginTargets,
  STAKING_YIELD_DAYS,
  stakingYieldFromHistory,
  storedSpotCostBps,
} from "@/lib/efficient-option";
import type { EarnData, SourceFreshness } from "@/lib/earn-view";
import type { CheckInputs } from "@/lib/hedge-checks";
import type { MarginOption } from "@/lib/hedge-row";
import { spotRoundTrip } from "@/lib/jupiter";
import { roundTripCostBps } from "@/lib/math";
import { otherVenueMarkets } from "@/lib/other-venues";
import { fetchCollateralAssets, type MarginAsset } from "@/lib/phoenix-collateral";
import { phoenixLeverageTiers } from "@/lib/phoenix-sdk";
import { fetchStakePoolRate } from "@/lib/stake-pool";
import { fetchPhoenixMarks, fetchSolanaFunding, liveRateKey, withVenueFunding, type SolanaFunding } from "@/lib/solana-funding";
import { loadDayAgo } from "@/lib/day-ago";
import { buildEfficientRows, buildSpotRows, xstockCoinId, type PhoenixLeverageTiers, type SpotRow } from "@/lib/scanner-model";
import { loadSpotQuotes, type SpotQuote } from "@/lib/spot-quotes";
import { historyKey, SOLANA_VENUE_IDS, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID, type VenueId } from "@/lib/venues";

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
// expire 600: the shared cache (cache-handlers/turso.mjs) serves an entry until it expires while a fresh one builds,
// so a first visit after a quiet spell never shows prices more than 10 minutes old.
const MARKET_CACHE = { stale: 30, revalidate: 30, expire: 600 };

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
 * Stored 7-day histories and spot quotes, and the newest stored Phoenix funding
 * hour (unix seconds; null before any); empty when Turso isn't configured or
 * the cron hasn't run. The hourly cron writes them, so 5 minutes is plenty.
 */
export async function getStored(): Promise<{
  weeks: Record<string, number[] | null>;
  quotes: Record<string, SpotQuote>;
  dayAgoRates: Record<string, number>;
  latestHistoryHour: number | null;
}> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  const db = getDb();
  if (!db) return { weeks: {}, quotes: {}, dayAgoRates: {}, latestHistoryHour: null };
  const nowSeconds = Math.floor(Date.now() / 1000);
  const currentHour = Math.floor(nowSeconds / HOUR) * HOUR;
  const [weeks, quotes, dayAgo, latest] = await Promise.all([
    loadWeeks(db, currentHour).catch(missingTable({})),
    loadSpotQuotes(db).catch(missingTable({})),
    loadDayAgo(db, nowSeconds),
    latestHours(db).catch(missingTable({} as Record<string, number>)),
  ]);
  const phoenixPrefix = historyKey(SPOT_PERP_VENUE_ID, "");
  const phoenixHours = Object.entries(latest).flatMap(([key, hour]) => (key.startsWith(phoenixPrefix) ? [hour] : []));
  return {
    weeks,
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
  /** Standard hedges (USDC margin) on markets whose funding pays shorts, ranked over EXAMPLE_HOLD_DAYS, each with the margin tokens its perp takes. */
  rows: SpotRow[];
  /** Efficient hedges: every Phoenix market × margin token with a Jupiter quote, paying or not, best return on capital first. */
  efficientRows: SpotRow[];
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

/** A market whose checks are read: its asset, Phoenix symbol, the CoinGecko coin priced for the basis, and the mint whose exit liquidity counts (none when the row's margin token brings its own). */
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

/** A live $1,000 Jupiter buy-and-sell of a margin token, in bps, and when it was quoted (ms), for a token the hourly cron hasn't quoted yet; refreshed every 10 minutes, server only. */
async function getLiveSpotCost(mint: string): Promise<{ costBps: number; quotedAt: number }> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  const { returnedUsd } = await spotRoundTrip(mint, SPOT_PERP_SIZE_USD);
  return { costBps: roundTripCostBps(SPOT_PERP_SIZE_USD, returnedUsd), quotedAt: Date.now() };
}

/** Staking figures change slowly: stake-pool rates and the 30-day CoinGecko history are refreshed every 15 minutes. */
const STAKING_CACHE = { stale: 300, revalidate: 900, expire: 3600 };

/** A liquid staking token's stake-pool rate (underlying per token) and when it was read (ms); throws (uncached) when the pool can't be read. */
async function getStakePoolRate(symbol: string): Promise<{ rate: number; at: number }> {
  "use cache";
  cacheLife(STAKING_CACHE);
  return { rate: await fetchStakePoolRate(symbol), at: Date.now() };
}

/** A token's yearly staking yield from its 30-day price ratio to the underlying coin, and when it was read (ms); throws (uncached) when CoinGecko fails. */
async function getStakingYield(tokenId: string, underlyingId: string): Promise<{ yield: number | null; at: number }> {
  "use cache";
  cacheLife(STAKING_CACHE);
  const [token, underlying] = await Promise.all([getPriceHistory(tokenId, STAKING_YIELD_DAYS), getPriceHistory(underlyingId, STAKING_YIELD_DAYS)]);
  return { yield: stakingYieldFromHistory(token, underlying), at: Date.now() };
}

/** Margin options with when each one's Jupiter round trip was quoted (ms, by token) and the oldest staking read behind them (ms; null without one). */
type LoadedMargins = { options: MarginOption[]; quotedAt: Record<string, number>; stakingAt: number | null };

/**
 * Every margin token Phoenix's live registry maps to a perp, with its stake
 * pool's rate (LSTs), CoinGecko's 30-day staking yield (both every 15
 * minutes), peg and exit liquidity, and its Jupiter round trip (the hourly
 * cron's stored quote; a cached live one only when none is stored). Loaded
 * whether or not the hedge is switched on (`buildable` says if it can be
 * built); a source that fails leaves its figure out.
 */
async function loadMarginOptions(registry: readonly MarginAsset[], data: MarketData, quotes: Record<string, SpotQuote>): Promise<LoadedMargins> {
  const targets = marginTargets(registry, data.markets, data.spotMints);
  if (targets.length === 0) return { options: [], quotedAt: {}, stakingAt: null };
  const mints = await getSolanaMints().catch(orEmpty("CoinGecko mints", {} as Record<string, string>));
  const coinByMint = Object.fromEntries(Object.entries(mints).map(([coinId, mint]) => [mint, coinId]));
  const nowSeconds = Date.now() / 1000;
  const priced = targets.map(({ token, market, mint }) => ({
    token,
    mint,
    // The coin the token stands for: the Phoenix market's (solana for JitoSOL, hSOL and SOL; bitcoin for cbBTC).
    underlyingId: market.asset.kind === "coin" ? market.asset.id : null,
    tokenId: token.mint ? (coinByMint[token.mint] ?? null) : null,
    staked: marginKind(token.symbol) === "staked",
  }));
  const priceIds = [...new Set(priced.flatMap((t) => [t.tokenId, t.underlyingId].filter((id): id is string => id !== null)))];
  const prices = await getCheckPrices(priceIds).catch(orEmpty("Margin token prices", {} as Record<string, number>));
  // Live quotes one after another: Jupiter rate-limits parallel calls (spotRoundTrip waits after each).
  let queue: Promise<unknown> = Promise.resolve();
  const liveCost = (mint: string) => {
    const next = queue.then(() => getLiveSpotCost(mint));
    queue = next.catch(() => null);
    return next;
  };
  const quotedAt: Record<string, number> = {};
  const stakingReads: number[] = [];
  const options = await Promise.all(
    priced.map(async ({ token, mint, underlyingId, tokenId, staked }) => {
      const storedQuote = quotes[marginQuoteKey(mint)];
      const stored = storedSpotCostBps(storedQuote, mint, nowSeconds);
      const [rate, staking, liquidity, cost] = await Promise.all([
        staked ? getStakePoolRate(token.symbol).catch(orEmpty(`${token.symbol} stake pool`, null)) : null,
        staked && tokenId && underlyingId ? getStakingYield(tokenId, underlyingId).catch(orEmpty(`${token.symbol} price history`, null)) : null,
        getExitLiquidityUsd(mint).catch(orEmpty(`${token.symbol} exit liquidity`, null)),
        stored !== null && storedQuote
          ? { costBps: stored, quotedAt: storedQuote.quotedAt * 1000 }
          : liveCost(mint).catch(orEmpty(`${token.symbol} Jupiter round trip`, null)),
      ]);
      if (cost) quotedAt[token.symbol] = cost.quotedAt;
      for (const read of [rate, staking]) if (read) stakingReads.push(read.at);
      return marginOption(token, {
        exchangeRate: rate?.rate ?? null,
        stakingYield: staking?.yield ?? null,
        tokenUsd: tokenId ? (prices[tokenId] ?? null) : null,
        underlyingUsd: underlyingId ? (prices[underlyingId] ?? null) : null,
        exitLiquidityUsd: liquidity,
        nativeMint: mint,
        spotCostBps: cost?.costBps ?? null,
        buildable: isMarginBuildable(token.symbol),
      });
    })
  );
  return {
    options: options.filter((o): o is MarginOption => o !== null),
    quotedAt,
    stakingAt: stakingReads.length ? Math.min(...stakingReads) : null,
  };
}

/**
 * Earn's rows: standard hedges on Phoenix markets that pay shorts and whose
 * spot token passed the Jupiter checks, and efficient hedges on every paying
 * Phoenix market a margin token backs, with CoinGecko checks and grades.
 * Refreshed every 30 seconds with the market data; each slower source keeps
 * its own cache (stored data 5 minutes, checks 10, staking 15).
 */
export async function getSpotRows(): Promise<SpotData> {
  "use cache";
  cacheLife(MARKET_CACHE);
  const [data, stored, medians, registry, leverageTiers] = await Promise.all([
    getMarketData(),
    getStored(),
    getMarketMedians().catch(orEmpty("Market median", {} as Record<string, Benchmark>)),
    fetchCollateralAssets().catch(orEmpty("Phoenix collateral registry", [] as MarginAsset[])),
    phoenixLeverageTiers().catch(orEmpty("Phoenix leverage tiers", {} as PhoenixLeverageTiers)),
  ]);
  const { latestHistoryHour, ...storedRows } = stored;
  const input = { markets: data.markets, spotMints: data.spotMints, ...storedRows, now: new Date() };
  const standard: CheckTarget[] = buildSpotRows(input).map((r) => ({
    key: r.asset.key,
    kind: r.asset.kind,
    symbol: r.symbol,
    coinId: data.spotCoinIds[r.asset.key] ?? null,
    mint: data.spotMints[r.asset.key] ?? null,
  }));
  // Markets a margin token backs that have no standard row: their coin's price for the basis; exit liquidity is the token's.
  const backed: CheckTarget[] = data.markets.flatMap((m) =>
    m.venue.id === SPOT_PERP_VENUE_ID &&
    m.asset.kind === "coin" &&
    registry.some((a) => a.perpSymbol === m.symbol.toUpperCase()) &&
    !standard.some((t) => t.key === m.asset.key)
      ? [{ key: m.asset.key, kind: m.asset.kind, symbol: m.symbol, coinId: m.asset.id, mint: null }]
      : []
  );
  const [checkInputs, margins] = await Promise.all([
    loadCheckInputs([...standard, ...backed], medians),
    loadMarginOptions(registry, data, stored.quotes),
  ]);
  const marginOptions = margins.options;
  const rows = buildSpotRows({ ...input, checkInputs, marginOptions, leverageTiers });
  const efficientRows = buildEfficientRows({
    markets: data.markets,
    weeks: stored.weeks,
    dayAgoRates: stored.dayAgoRates,
    now: input.now,
    marginOptions,
    checkInputs,
    quotes: stored.quotes,
    spotMints: data.spotMints,
    leverageTiers,
  });
  // The Jupiter round trips priced into the rows' fees: each standard row's stored quote, each efficient row's margin token quote.
  const quoteTimes = [
    ...rows.flatMap((r) => (stored.quotes[r.asset.key] ? [stored.quotes[r.asset.key].quotedAt * 1000] : [])),
    ...efficientRows.flatMap((r) => (margins.quotedAt[r.margin] === undefined ? [] : [margins.quotedAt[r.margin]])),
  ];
  const staked = efficientRows.some((r) => r.kind === "staked");
  return {
    fetchedAt: data.fetchedAt,
    freshness: {
      market: data.fetchedAt,
      quotes: quoteTimes.length ? Math.min(...quoteTimes) : null,
      history: latestHistoryHour === null ? null : latestHistoryHour * 1000,
      staking: staked ? margins.stakingAt : null,
    },
    rows,
    efficientRows,
    logos: data.logos,
  };
}

/** GET /api/earn's body: Earn's rows and when each source behind them last updated. Throws when the market data fails. */
export async function getEarnData(): Promise<EarnData> {
  const { fetchedAt, rows, efficientRows, freshness } = await getSpotRows();
  return { fetchedAt, rows, efficientRows, freshness };
}
