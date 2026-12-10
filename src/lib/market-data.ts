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
import {
  marginKind,
  marginOption,
  marginQuoteKey,
  marginTargets,
  STAKING_YIELD_DAYS,
  stakingYieldFromHistory,
  storedSpotCostBps,
} from "@/lib/efficient-option";
import type { CheckInputs } from "@/lib/hedge-checks";
import type { MarginOption } from "@/lib/hedge-row";
import { spotRoundTrip } from "@/lib/jupiter";
import { median, networkFeeLamports, networkFeesUsd, roundTripCostBps } from "@/lib/math";
import { rpcCall } from "@/lib/solana-rpc";
import { z } from "zod";
import { fetchCollateralAssets, type MarginAsset } from "@/lib/phoenix-collateral";
import { fetchStakePoolRate } from "@/lib/stake-pool";
import { fetchPhoenixMarks, fetchSolanaFunding, withVenueFunding } from "@/lib/solana-funding";
import { snapshotNear } from "@/lib/snapshot-store";
import { buildEfficientRows, buildSpotRows, xstockCoinId, type SpotRow } from "@/lib/scanner-model";
import { loadSpotQuotes, type SpotQuote } from "@/lib/spot-quotes";
import { SOLANA_VENUE_IDS, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID } from "@/lib/venues";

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

export type SpotData = {
  fetchedAt: number;
  /** Estimated network fees to open and close a hedge, in USD; null when unknown. */
  fixedFeesUsd: number | null;
  /** Standard hedges (USDC margin), each with the margin tokens its perp takes. */
  rows: SpotRow[];
  /** Staked and efficient hedges: one per Phoenix market × margin token, best return on capital first. */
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
async function loadCheckInputs(targets: readonly CheckTarget[], pairs: PairData | null): Promise<Record<string, CheckInputs>> {
  const coinIds = [...new Set(targets.flatMap((t) => (t.coinId ? [t.coinId] : [])))];
  const rwaIds = targets.filter((t) => t.kind === "rwa").map((t) => t.key.slice("rwa:".length));
  const [marks, prices, rwaPrices, liquidity] = await Promise.all([
    getPhoenixMarks().catch(orEmpty("Phoenix marks", {} as Record<string, number>)),
    getCheckPrices(coinIds).catch(orEmpty("CoinGecko spot prices", {} as Record<string, number>)),
    getRwaPrices(rwaIds).catch(orEmpty("CoinGecko RWA prices", {} as Record<string, number>)),
    Promise.all(targets.map((t) => (t.mint ? getExitLiquidityUsd(t.mint).catch(orEmpty(`Exit liquidity for ${t.key}`, null)) : null))),
  ]);
  const medians = pairs ? marketMedians(pairs.universe.markets, pairs.venues) : {};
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

/** A live $1,000 Jupiter buy-and-sell of a margin token, in bps, for a token the hourly cron hasn't quoted yet; refreshed every 10 minutes, server only. */
async function getLiveSpotCostBps(mint: string): Promise<number> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  const { returnedUsd } = await spotRoundTrip(mint, SPOT_PERP_SIZE_USD);
  return roundTripCostBps(SPOT_PERP_SIZE_USD, returnedUsd);
}

/**
 * Every margin token Phoenix's live registry maps to a perp, with its stake
 * pool's rate (LSTs), CoinGecko's 30-day staking yield, peg and exit
 * liquidity, and its Jupiter round trip (the hourly cron's stored quote; a
 * cached live one only when none is stored). Loaded whether or not the hedge
 * is switched on (`buildable` says if it can be built); a source that fails
 * leaves its figure out.
 */
async function loadMarginOptions(registry: readonly MarginAsset[], data: MarketData, quotes: Record<string, SpotQuote>): Promise<MarginOption[]> {
  const targets = marginTargets(registry, data.markets, data.spotMints);
  if (targets.length === 0) return [];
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
  const liveCostBps = (mint: string) => {
    const next = queue.then(() => getLiveSpotCostBps(mint));
    queue = next.catch(() => null);
    return next;
  };
  const options = await Promise.all(
    priced.map(async ({ token, mint, underlyingId, tokenId, staked }) => {
      const stored = storedSpotCostBps(quotes[marginQuoteKey(mint)], mint, nowSeconds);
      const [rate, history, liquidity, spotCostBps] = await Promise.all([
        staked ? fetchStakePoolRate(token.symbol).catch(orEmpty(`${token.symbol} stake pool`, null)) : null,
        staked && tokenId && underlyingId
          ? Promise.all([getPriceHistory(tokenId, STAKING_YIELD_DAYS), getPriceHistory(underlyingId, STAKING_YIELD_DAYS)]).catch(
              orEmpty(`${token.symbol} price history`, null)
            )
          : null,
        getExitLiquidityUsd(mint).catch(orEmpty(`${token.symbol} exit liquidity`, null)),
        stored ?? liveCostBps(mint).catch(orEmpty(`${token.symbol} Jupiter round trip`, null)),
      ]);
      return marginOption(token, {
        exchangeRate: rate,
        stakingYield: history ? stakingYieldFromHistory(history[0], history[1]) : null,
        tokenUsd: tokenId ? (prices[tokenId] ?? null) : null,
        underlyingUsd: underlyingId ? (prices[underlyingId] ?? null) : null,
        exitLiquidityUsd: liquidity,
        nativeMint: mint,
        spotCostBps,
        buildable: EFFICIENT_HEDGE_ENABLED && EFFICIENT_MARGIN_TOKENS.includes(token.symbol),
      });
    })
  );
  return options.filter((o): o is MarginOption => o !== null);
}

/**
 * Compute-unit limit of a one-click open or close: the most a simulated open used (336k CU, Jupiter swap +
 * Phoenix deposit and order, in the efficient-hedge simulations) padded ×1.5 like computeUnitLimitFor.
 */
const TYPICAL_HEDGE_COMPUTE_UNITS = 504_000;
/** One transaction to open, one to close. */
const OPEN_AND_CLOSE = 2;
const prioritizationSchema = z.array(z.object({ prioritizationFee: z.number() }));

/**
 * Network fees to open and close a hedge, in USD: base fee + the median recent
 * priority fee × typical compute units, at CoinGecko's SOL price. Refreshed
 * every 2 minutes, server only; null when the RPC or the price is unavailable.
 * Also returns the SOL price, so a quote's real network fee can be priced the same way.
 */
async function getHedgeNetworkFees(): Promise<{ fixedFeesUsd: number | null; solUsd: number | null }> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [fees, prices] = await Promise.all([
    rpcCall("getRecentPrioritizationFees", [[]], prioritizationSchema).catch(orEmpty("Priority fees", null)),
    getCheckPrices(["solana"]).catch(orEmpty("SOL price", {} as Record<string, number>)),
  ]);
  const solUsd = prices.solana ?? null;
  if (!fees || solUsd === null) return { fixedFeesUsd: null, solUsd };
  const price = Math.ceil(median(fees.map((f) => f.prioritizationFee)) ?? 0);
  const lamports = networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: price, computeUnitLimit: TYPICAL_HEDGE_COMPUTE_UNITS });
  return { fixedFeesUsd: networkFeesUsd(lamports, OPEN_AND_CLOSE, solUsd), solUsd };
}

/**
 * Spot + perp rows: standard hedges on Phoenix markets whose spot token passed
 * the Jupiter checks, and staked and efficient hedges on every Phoenix market
 * a margin token backs, with fees, CoinGecko checks and grades.
 */
export async function getSpotRows(): Promise<SpotData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [data, stored, pairs, registry, network] = await Promise.all([
    getMarketData(),
    getStored(),
    getPairData().catch(orEmpty("Market median", null)),
    fetchCollateralAssets().catch(orEmpty("Phoenix collateral registry", [] as MarginAsset[])),
    getHedgeNetworkFees(),
  ]);
  const input = { markets: data.markets, spotMints: data.spotMints, ...stored, now: new Date() };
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
  const [checkInputs, marginOptions] = await Promise.all([loadCheckInputs([...standard, ...backed], pairs), loadMarginOptions(registry, data, stored.quotes)]);
  return {
    fetchedAt: data.fetchedAt,
    fixedFeesUsd: network.fixedFeesUsd,
    rows: buildSpotRows({ ...input, checkInputs, marginOptions, ...network }),
    efficientRows: buildEfficientRows({ markets: data.markets, weeks: stored.weeks, dayAgoRates: stored.dayAgoRates, now: input.now, marginOptions, checkInputs, ...network }),
    logos: data.logos,
  };
}
