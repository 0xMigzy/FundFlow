import "server-only";

import { cacheLife } from "next/cache";

import type { Benchmark } from "@/lib/benchmark";
import { getExchangeLogos, getOtherPerpTickers, type PerpTicker } from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import { loadFundingIntervals, NO_INTERVALS } from "@/lib/funding-intervals";
import { loadFundingWeeks } from "@/lib/funding-weeks";
import { HISTORY_HOURS, latestHours, loadHourlyWeeks } from "@/lib/history";
import { getMarketData, getMarketMedians, getSpotRows } from "@/lib/market-data";
import { otherVenueMarkets } from "@/lib/other-venues";
import { buildScanData, encodeScanData, type ScanData, type ScanWire } from "@/lib/scan-routes";
import { SPOT_PERP_VENUE_ID } from "@/lib/venues";

const HOUR = 3600;

function unavailable<T>(what: string, empty: T) {
  return (error: unknown): T => {
    console.error(`${what} unavailable:`, error instanceof Error ? error.message : error);
    return empty;
  };
}

/** Tables only exist once the cron has run. */
function missingTable<T>(empty: T) {
  return (error: unknown): T => {
    if (error instanceof Error && error.message.includes("no such table")) return empty;
    throw error;
  };
}

type StoredWeeks = { weeks: Record<string, (number | null)[]>; historyAt: number | null };

/**
 * Every stored market's last 168 hours, hour-aligned: the Solana venues' own
 * history (funding_history) and the other venues' hourly record
 * (funding_weeks), and the newest stored hour (ms). The hourly cron writes
 * both, so 5 minutes is plenty; empty without Turso.
 */
async function getStoredWeeks(): Promise<StoredWeeks> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  const db = getDb();
  if (!db) return { weeks: {}, historyAt: null };
  const currentHour = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  const [solana, other, latest] = await Promise.all([
    loadHourlyWeeks(db, currentHour).catch(missingTable({})),
    loadFundingWeeks(db, currentHour).catch(missingTable({})),
    latestHours(db).catch(missingTable({} as Record<string, number>)),
  ]);
  // The other venues' newest hour: the latest slot any of their rows fills (slot 167 is the current hour).
  let newestSlot = -1;
  for (const week of Object.values(other)) {
    for (let i = week.length - 1; i > newestSlot; i--) {
      if (week[i] !== null) {
        newestSlot = i;
        break;
      }
    }
  }
  const hours = [...Object.values(latest), ...(newestSlot < 0 ? [] : [currentHour - (HISTORY_HOURS - 1 - newestSlot) * HOUR])];
  return { weeks: { ...other, ...solana }, historyAt: hours.length ? Math.max(...hours) * 1000 : null };
}

/**
 * Scan's data: every tracked venue, and every asset a supported venue lists
 * with one leg per venue and every route (src/lib/scan-routes.ts). Not cached
 * itself (getScanWire caches the packed form every 30 seconds); each source
 * keeps its own cache (Solana venues 30 s, other venues' CoinGecko tickers 10
 * minutes, medians 2, stored history 5). Throws when the Solana venues'
 * market data fails; any other source that fails leaves its part out (other
 * venues show no data, routes no history).
 */
export async function getScanData(): Promise<ScanData> {
  const db = getDb();
  const [data, other, intervals, stored, medians, spot, logos] = await Promise.all([
    getMarketData(),
    getOtherPerpTickers().catch(unavailable("Other venues' CoinGecko tickers", { tickers: [] as PerpTicker[], fetchedAt: null })),
    db ? loadFundingIntervals(db).catch(missingTable(NO_INTERVALS)) : NO_INTERVALS,
    getStoredWeeks().catch(unavailable("Stored funding history", { weeks: {}, historyAt: null } as StoredWeeks)),
    getMarketMedians().catch(unavailable("Market median", {} as Record<string, Benchmark>)),
    getSpotRows().catch(unavailable("Earn's rows", null)),
    getExchangeLogos().catch(unavailable("CoinGecko exchange logos", {} as Record<string, string>)),
  ]);
  const { venues, markets } = buildScanData({
    solana: { markets: data.markets, fetchedAt: data.fetchedAt, venueFetchedAt: data.venueFetchedAt, venueRated: data.venueRated },
    other: { ...otherVenueMarkets({ solanaMarkets: data.markets, tickers: other.tickers, intervals }), fetchedAt: other.fetchedAt },
    logos,
    medians,
    weeks: stored.weeks,
    earnKeys: new Set(spot?.rows.filter((r) => r.venue.id === SPOT_PERP_VENUE_ID).map((r) => r.key) ?? []),
    now: new Date(),
  });
  return { fetchedAt: data.fetchedAt, venues, markets, historyAt: stored.historyAt };
}

/** getScanData packed for sending (src/lib/scan-routes.ts encodeScanData): GET /api/scan's body and the Scan page's first data. */
export async function getScanWire(): Promise<ScanWire> {
  "use cache";
  // expire 600: past it, a request waits for fresh data rather than show a stale snapshot (see MARKET_CACHE).
  cacheLife({ stale: 30, revalidate: 30, expire: 600 });
  return encodeScanData(await getScanData());
}
