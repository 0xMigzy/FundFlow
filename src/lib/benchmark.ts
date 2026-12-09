// The market median shown next to Phoenix's funding: what the other venues
// pay shorts on the same asset right now, from CoinGecko. Each rate is turned
// into an hourly rate with its market's own funding interval (markets whose
// interval isn't verified are left out), each venue counts once (its deepest
// market), and the median needs at least BENCHMARK_MIN_VENUES venues.
// Pure: src/lib/market-data.ts loads the inputs.
import { assetKeyFor, rwaIdsBySymbol } from "@/lib/asset-match";
import type { PerpTicker } from "@/lib/coingecko";
import { intervalFor, type StoredIntervals } from "@/lib/funding-intervals";
import { fundingAprFromHourlyRate, hourlyRateFromPercent, median } from "@/lib/math";
import { SPOT_PERP_VENUE_ID, venueById } from "@/lib/venues";

/** Fewer venues than this and no median is shown. */
export const BENCHMARK_MIN_VENUES = 3;

/** One other venue's market on an asset Phoenix lists, with its rate per hour. */
export type BenchmarkMarket = {
  assetKey: string;
  venueId: string;
  symbol: string;
  /** Funding as a fraction per hour, from the market's own interval. */
  hourlyRate: number;
  openInterestUsd: number;
};

/** The market median for one asset: funding APR, and how many venues it was taken across. */
export type Benchmark = { medianApr: number; venues: number };

type BenchmarkAsset = { key: string; kind: "coin" | "rwa"; symbol: string };

/**
 * Other venues' markets on the given assets whose funding interval is
 * verified. Assets match on CoinGecko's coin or RWA id; stocks a venue lists
 * without an rwa_id match on their base symbol (AAPL.US is AAPL).
 */
export function benchmarkMarkets(
  assets: readonly BenchmarkAsset[],
  tickers: readonly PerpTicker[],
  intervals: StoredIntervals
): BenchmarkMarket[] {
  const wanted = new Set(assets.map((a) => a.key));
  const rwaBySymbol = rwaIdsBySymbol(
    Object.fromEntries(assets.flatMap((a) => (a.kind === "rwa" ? [[a.key.slice("rwa:".length), a.symbol]] : [])))
  );
  const markets: BenchmarkMarket[] = [];
  for (const t of tickers) {
    if (t.venueId === SPOT_PERP_VENUE_ID) continue;
    const venue = venueById(t.venueId);
    const assetKey = venue && assetKeyFor(t, rwaBySymbol);
    if (!venue || !assetKey || !wanted.has(assetKey)) continue;
    const interval = intervalFor(venue, t.symbol, intervals);
    if (!interval) continue;
    markets.push({
      assetKey,
      venueId: venue.id,
      symbol: t.symbol,
      hourlyRate: hourlyRateFromPercent(t.fundingRatePercent, interval.hours),
      openInterestUsd: t.openInterestUsd,
    });
  }
  return markets;
}

/** The median funding APR per asset key across venues (each venue's deepest market); assets under the minimum are left out. */
export function marketBenchmarks(markets: readonly BenchmarkMarket[]): Record<string, Benchmark> {
  const deepest = new Map<string, Map<string, BenchmarkMarket>>();
  for (const m of markets) {
    const byVenue = deepest.get(m.assetKey) ?? new Map<string, BenchmarkMarket>();
    const current = byVenue.get(m.venueId);
    if (!current || m.openInterestUsd > current.openInterestUsd) byVenue.set(m.venueId, m);
    deepest.set(m.assetKey, byVenue);
  }
  const out: Record<string, Benchmark> = {};
  for (const [assetKey, byVenue] of deepest) {
    if (byVenue.size < BENCHMARK_MIN_VENUES) continue;
    const apr = median([...byVenue.values()].map((m) => fundingAprFromHourlyRate(m.hourlyRate)));
    if (apr !== null) out[assetKey] = { medianApr: apr, venues: byVenue.size };
  }
  return out;
}
