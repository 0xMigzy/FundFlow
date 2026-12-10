import "server-only";

import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@libsql/client";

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
  fetchVenueHistory,
  HISTORY_HOURS,
  HistoryHttpError,
  latestHours,
  migrateHistory,
  saveHistory,
} from "@/lib/history";
import { marginQuoteKey, marginTargets } from "@/lib/efficient-option";
import { getJupiterTokens, spotRoundTrip } from "@/lib/jupiter";
import { tokenPriceUsd } from "@/lib/math";
import type { MarketData } from "@/lib/market-data";
import { buildPairData } from "@/lib/pair-data";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import { loadSpotQuotes, migrateSpotQuotes, quoteQueue, saveSpotQuote } from "@/lib/spot-quotes";
import { INTERVAL_FETCHERS } from "@/lib/venue-intervals";
import { historyKey, isSolanaVenue, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID, venueById, type VenueId } from "@/lib/venues";

const HOUR = 3600;
/** Pause between history requests to one venue; Phoenix asks clients to back off on 429 and sends Retry-After. */
const HISTORY_GAP_MS: Partial<Record<VenueId, number>> = { phoenix: 300, bulk: 300, "backpack-futures": 300 };
/** Longest Retry-After we wait for before leaving a venue to the next hourly run. */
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
 * Records this hour's rate of every market on the other venues that can pair
 * with a Solana venue's market (funding_weeks), for pair grades.
 */
export async function recordOtherVenueHour(
  db: Client,
  data: MarketData,
  otherTickers: readonly PerpTicker[],
  intervals: StoredIntervals,
  nowSeconds: number
): Promise<number> {
  const { universe } = buildPairData({
    solanaMarkets: data.markets,
    fetchedAt: data.fetchedAt,
    otherTickers,
    otherFetchedAt: data.fetchedAt,
    intervals,
    logos: {},
    weeks: {},
    now: new Date(nowSeconds * 1000),
  });
  const entries = universe.markets
    .filter((m) => !isSolanaVenue(m.venue))
    .map((m) => ({ venueId: m.venue, symbol: m.symbol, ratePerHour: m.hourlyRate }));
  return saveFundingHour(db, Math.floor(nowSeconds / HOUR) * HOUR, entries);
}

/**
 * Fetches what's missing of each market's last 7 days from the venues' funding
 * history APIs. Each venue is read one market at a time, deepest markets first;
 * a venue that rate limits is left until the next run.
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

  const byVenue = new Map<VenueId, IntervalTicker[]>();
  const due = tickers
    .filter((t) => (latest[historyKey(t.venueId, t.symbol)] ?? 0) < currentHour)
    .sort((a, b) => b.openInterestUsd - a.openInterestUsd);
  for (const t of due) {
    const venue = venueById(t.venueId);
    if (venue?.history) byVenue.set(venue.id, [...(byVenue.get(venue.id) ?? []), t]);
  }

  await Promise.all(
    [...byVenue].map(async ([venueId, list]) => {
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (Date.now() > deadline) {
          skipped += list.length - i;
          return;
        }
        const stored = latest[historyKey(venueId, t.symbol)];
        const since = Math.max(stored ?? 0, currentHour - HISTORY_HOURS * HOUR);
        try {
          const points = await fetchVenueHistory(venueId, t.symbol, since, t.fundingIntervalHours);
          if (points.length) await saveHistory(db, venueId, t.symbol, points);
        } catch (error) {
          if (error instanceof HistoryHttpError && error.status === 429) {
            const wait = error.retryAfterSeconds;
            if (wait !== null && wait <= MAX_RETRY_AFTER_SECONDS) {
              await sleep(wait * 1000);
              i--; // retry this market
              continue;
            }
            skipped += list.length - i;
            console.error(`History: ${venueId} is rate limiting; ${list.length - i} markets left for the next run.`);
            return;
          }
          failed++;
          console.error(`History for ${venueId} ${t.symbol} unavailable:`, error);
        }
        await sleep(HISTORY_GAP_MS[venueId] ?? 300);
      }
    })
  );
  return { markets: tickers.length, failed, skipped };
}

/**
 * Quotes a batch of Phoenix markets' spot legs and of Phoenix's margin tokens
 * (key margin:<mint>, with the price of the perp each backs) on Jupiter (never
 * quoted or with a changed mint first, then the oldest) and stores each with
 * the mint, the executable spot price, Phoenix's price and Jupiter's
 * verification of the token.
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
  // Every margin token in Phoenix's live registry (JitoSOL, SOL, cbBTC…), keyed by its mint, with the price of the perp it backs.
  const registry = await fetchCollateralAssets().catch((error: unknown) => {
    console.error("Phoenix collateral registry unavailable:", error instanceof Error ? error.message : error);
    return [];
  });
  for (const { market, mint } of marginTargets(registry, data.markets, data.spotMints)) {
    if (market.priceUsd !== null && market.priceUsd > 0) phoenix.set(marginQuoteKey(mint), { mint, perpPriceUsd: market.priceUsd });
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
