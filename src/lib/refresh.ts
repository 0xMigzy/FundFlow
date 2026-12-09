import "server-only";

import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@libsql/client";

import { benchmarkMarkets } from "@/lib/benchmark";
import type { PerpTicker } from "@/lib/coingecko";
import {
  loadFundingIntervals,
  migrateFundingIntervals,
  saveFundingIntervals,
  type IntervalTicker,
  type StoredIntervals,
} from "@/lib/funding-intervals";
import { saveFundingHour } from "@/lib/funding-weeks";
import {
  fetchPhoenixHistory,
  HISTORY_HOURS,
  HistoryHttpError,
  latestHours,
  migrateHistory,
  saveHistory,
} from "@/lib/history";
import { getJupiterTokens, spotRoundTrip } from "@/lib/jupiter";
import { tokenPriceUsd } from "@/lib/math";
import type { MarketData } from "@/lib/market-data";
import { loadSpotQuotes, migrateSpotQuotes, quoteQueue, saveSpotQuote } from "@/lib/spot-quotes";
import { INTERVAL_FETCHERS } from "@/lib/venue-intervals";
import { historyKey, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID } from "@/lib/venues";

const HOUR = 3600;
/** Pause between Phoenix history requests; Phoenix asks clients to back off on 429 and sends Retry-After. */
const HISTORY_GAP_MS = 300;
/** Longest Retry-After we wait for before leaving the rest to the next hourly run. */
const MAX_RETRY_AFTER_SECONDS = 5;
/** Stop starting history requests after this long, so the hourly workflow gets its answer well inside its timeout. */
const HISTORY_BUDGET_MS = 75_000;
/** Jupiter quotes per hourly run: two calls each, one call per ~1s with a key, per ~2s without. */
const SPOT_QUOTES_PER_RUN_WITH_KEY = 30;
const SPOT_QUOTES_PER_RUN_KEYLESS = 10;

/**
 * Reads every market's funding interval from each venue that sets it per market
 * (in parallel) and returns every stored interval. A venue that doesn't answer
 * keeps its stored intervals.
 */
export async function refreshFundingIntervals(db: Client, nowSeconds: number): Promise<StoredIntervals> {
  await migrateFundingIntervals(db);
  const results = await Promise.allSettled(
    Object.entries(INTERVAL_FETCHERS).map(async ([venueId, read]) => {
      const intervals = await read();
      // An empty list means the response changed shape; keep what's stored.
      if (Object.keys(intervals).length === 0) throw new Error("no markets in the response");
      await saveFundingIntervals(db, venueId, intervals, Math.floor(nowSeconds));
      return venueId;
    })
  );
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      const venueId = Object.keys(INTERVAL_FETCHERS)[i];
      console.error(`Funding intervals: ${venueId} unavailable, keeping the stored ones:`, r.reason instanceof Error ? r.reason.message : r.reason);
    }
  });
  return loadFundingIntervals(db);
}

/**
 * Records this hour's rate of every other venue's market on an asset Phoenix
 * lists (funding_weeks): the markets behind the market median.
 */
export async function recordOtherVenueHour(
  db: Client,
  data: MarketData,
  otherTickers: readonly PerpTicker[],
  intervals: StoredIntervals,
  nowSeconds: number
): Promise<number> {
  const entries = benchmarkMarkets(
    data.markets.map((m) => m.asset),
    otherTickers,
    intervals
  ).map((m) => ({ venueId: m.venueId, symbol: m.symbol, ratePerHour: m.hourlyRate }));
  return saveFundingHour(db, Math.floor(nowSeconds / HOUR) * HOUR, entries);
}

/**
 * Fetches what's missing of each Phoenix market's last 7 days from Phoenix's
 * funding history API, one market at a time, deepest first; if Phoenix rate
 * limits, the rest wait for the next run.
 */
export async function refreshHistory(
  db: Client,
  tickers: readonly IntervalTicker[],
  nowSeconds: number
): Promise<{ markets: number; failed: number; skipped: number }> {
  await migrateHistory(db);
  const currentHour = Math.floor(nowSeconds / HOUR) * HOUR;
  const latest = await latestHours(db);
  const deadline = Date.now() + HISTORY_BUDGET_MS;
  let failed = 0;
  let skipped = 0;

  const due = tickers
    .filter((t) => t.venueId === SPOT_PERP_VENUE_ID && (latest[historyKey(t.venueId, t.symbol)] ?? 0) < currentHour)
    .sort((a, b) => b.openInterestUsd - a.openInterestUsd);
  for (let i = 0; i < due.length; i++) {
    const t = due[i];
    if (Date.now() > deadline) {
      skipped += due.length - i;
      break;
    }
    const stored = latest[historyKey(t.venueId, t.symbol)];
    const since = Math.max(stored ?? 0, currentHour - HISTORY_HOURS * HOUR);
    try {
      const points = await fetchPhoenixHistory(t.symbol, since, t.fundingIntervalHours);
      if (points.length) await saveHistory(db, t.venueId, t.symbol, points);
    } catch (error) {
      if (error instanceof HistoryHttpError && error.status === 429) {
        const wait = error.retryAfterSeconds;
        if (wait !== null && wait <= MAX_RETRY_AFTER_SECONDS) {
          await sleep(wait * 1000);
          i--; // retry this market
          continue;
        }
        skipped += due.length - i;
        console.error(`History: Phoenix is rate limiting; ${due.length - i} markets left for the next run.`);
        break;
      }
      failed++;
      console.error(`History for Phoenix ${t.symbol} unavailable:`, error);
    }
    await sleep(HISTORY_GAP_MS);
  }
  return { markets: tickers.length, failed, skipped };
}

/**
 * Quotes a batch of Phoenix markets' spot legs on Jupiter (never quoted or with
 * a changed mint first, then the oldest) and stores each with the mint, the
 * executable spot price, Phoenix's price and Jupiter's verification of the token.
 */
export async function refreshSpotQuotes(db: Client, data: MarketData, nowSeconds: number): Promise<number> {
  await migrateSpotQuotes(db);
  const stored = await loadSpotQuotes(db);
  // Every Phoenix market whose asset has a Solana token: funding can flip either way between runs.
  const phoenix = new Map<string, { mint: string; perpPriceUsd: number }>();
  for (const m of data.markets) {
    const mint = data.spotMints[m.asset.key];
    if (m.venue.id === SPOT_PERP_VENUE_ID && mint && m.priceUsd !== null && m.priceUsd > 0) {
      phoenix.set(m.asset.key, { mint, perpPriceUsd: m.priceUsd });
    }
  }
  const limit = process.env.JUPITER_API_KEY ? SPOT_QUOTES_PER_RUN_WITH_KEY : SPOT_QUOTES_PER_RUN_KEYLESS;
  const queue = quoteQueue(
    [...phoenix].map(([assetKey, { mint }]) => ({ assetKey, mint })),
    stored,
    nowSeconds,
    limit
  );
  if (queue.length === 0) return 0;

  const tokens = await getJupiterTokens(queue.map((key) => phoenix.get(key)!.mint));
  let quoted = 0;
  for (const assetKey of queue) {
    const { mint, perpPriceUsd } = phoenix.get(assetKey)!;
    const token = tokens.get(mint);
    if (!token) {
      console.error(`Spot quote for ${assetKey}: Jupiter doesn't list mint ${mint}.`);
      continue;
    }
    try {
      const { returnedUsd, tokensBought } = await spotRoundTrip(mint, SPOT_PERP_SIZE_USD);
      const spotPriceUsd = tokenPriceUsd(SPOT_PERP_SIZE_USD, tokensBought, token.decimals);
      if (spotPriceUsd === null) throw new Error("Jupiter returned no tokens");
      await saveSpotQuote(db, {
        assetKey,
        mint,
        amountUsd: SPOT_PERP_SIZE_USD,
        returnedUsd,
        spotPriceUsd,
        perpPriceUsd,
        verified: token.verified,
        quotedAt: Math.floor(Date.now() / 1000),
      });
      quoted++;
    } catch (error) {
      console.error(`Spot quote for ${assetKey} unavailable:`, error);
    }
  }
  return quoted;
}
