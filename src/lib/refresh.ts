import "server-only";

import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@libsql/client";

import type { PerpTicker } from "@/lib/coingecko";
import {
  fetchVenueHistory,
  HISTORY_HOURS,
  HistoryHttpError,
  latestHours,
  migrateHistory,
  saveHistory,
} from "@/lib/history";
import { spotRoundTripReturnUsd } from "@/lib/jupiter";
import { hourlyRateFromPercent } from "@/lib/math";
import type { MarketData } from "@/lib/market-data";
import { migrateSpotQuotes, quoteQueue, saveSpotQuote, loadSpotQuotes } from "@/lib/spot-quotes";
import { historyKey, SPOT_PERP_SIZE_USD, venueById } from "@/lib/venues";

const HOUR = 3600;
/**
 * Pause between history requests to one venue. Pacifica allows 100 request
 * credits a minute per IP (https://docs.pacifica.fi/api-documentation/api/rate-limits.md);
 * Phoenix asks clients to back off on 429 and sends Retry-After.
 */
const HISTORY_GAP_MS: Record<string, number> = { phoenix: 300, pacifica: 800, bulk: 300 };
/** Longest Retry-After we wait for before leaving a venue to the next hourly run. */
const MAX_RETRY_AFTER_SECONDS = 5;
/** Stop starting history requests after this long, so the hourly workflow gets its answer well inside its timeout. */
const HISTORY_BUDGET_MS = 75_000;
/** Jupiter quotes per hourly run: two calls each, one call per ~1s with a key, per ~2s without. */
const SPOT_QUOTES_PER_RUN_WITH_KEY = 30;
const SPOT_QUOTES_PER_RUN_KEYLESS = 10;

/**
 * Fetches what's missing of each market's last 7 days from venues that publish
 * history, and stores this hour's CoinGecko rate for venues that don't. Each
 * venue is read one market at a time, deepest markets first; a venue that rate
 * limits is left until the next run.
 */
export async function refreshHistory(
  db: Client,
  tickers: readonly PerpTicker[],
  nowSeconds: number
): Promise<{ markets: number; failed: number; skipped: number }> {
  await migrateHistory(db);
  const currentHour = Math.floor(nowSeconds / HOUR) * HOUR;
  const latest = await latestHours(db);
  const deadline = Date.now() + HISTORY_BUDGET_MS;
  let failed = 0;
  let skipped = 0;

  const due = tickers
    .filter((t) => venueById(t.venueId)?.history.kind === "api")
    .filter((t) => (latest[historyKey(t.venueId, t.symbol)] ?? 0) < currentHour)
    .sort((a, b) => b.openInterestUsd - a.openInterestUsd);
  const byVenue = new Map<string, PerpTicker[]>();
  for (const t of due) byVenue.set(t.venueId, [...(byVenue.get(t.venueId) ?? []), t]);

  await Promise.all(
    [...byVenue].map(async ([venueId, list]) => {
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (Date.now() > deadline) {
          skipped += list.length - i;
          return;
        }
        const stored = latest[historyKey(t.venueId, t.symbol)];
        const since = Math.max(stored ?? 0, currentHour - HISTORY_HOURS * HOUR);
        try {
          const points = await fetchVenueHistory(t.venueId, t.symbol, since);
          if (points.length) await saveHistory(db, t.venueId, t.symbol, points);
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
          console.error(`History for ${t.venueId} ${t.symbol} unavailable:`, error);
        }
        await sleep(HISTORY_GAP_MS[venueId] ?? 300);
      }
    })
  );

  for (const t of tickers) {
    const venue = venueById(t.venueId);
    if (venue?.history.kind !== "snapshots") continue;
    await saveHistory(db, t.venueId, t.symbol, [
      { hour: currentHour, ratePerHour: hourlyRateFromPercent(t.fundingRatePercent, venue.fundingIntervalHours) },
    ]);
  }
  return { markets: tickers.length, failed, skipped };
}

/** Quotes a batch of spot legs on Jupiter (never quoted first, then the oldest) and stores them. */
export async function refreshSpotQuotes(db: Client, data: MarketData, nowSeconds: number): Promise<number> {
  await migrateSpotQuotes(db);
  const stored = await loadSpotQuotes(db);
  // Only assets whose perp pays shorts somewhere need a spot leg.
  const wanted = [...new Set(data.markets.filter((m) => m.apr > 0 && data.spotMints[m.asset.key]).map((m) => m.asset.key))];
  const limit = process.env.JUPITER_API_KEY ? SPOT_QUOTES_PER_RUN_WITH_KEY : SPOT_QUOTES_PER_RUN_KEYLESS;
  const queue = quoteQueue(
    wanted,
    Object.fromEntries(Object.entries(stored).map(([key, q]) => [key, q.quotedAt])),
    nowSeconds,
    limit
  );
  let quoted = 0;
  for (const assetKey of queue) {
    try {
      const returnedUsd = await spotRoundTripReturnUsd(data.spotMints[assetKey], SPOT_PERP_SIZE_USD);
      await saveSpotQuote(db, { assetKey, amountUsd: SPOT_PERP_SIZE_USD, returnedUsd, quotedAt: Math.floor(Date.now() / 1000) });
      quoted++;
    } catch (error) {
      console.error(`Spot quote for ${assetKey} unavailable:`, error);
    }
  }
  return quoted;
}
