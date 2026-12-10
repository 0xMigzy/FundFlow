// The market median behind "Will it last": what the ranked non-Solana venues
// pay shorts on the same coin right now, from CoinGecko. It reads the other
// venues' markets (src/lib/other-venues.ts), whose rates are already hourly
// with each market's own interval and matched on CoinGecko ids. Each venue counts once (its deepest
// market), low-precision venues and markets are left out, and the median
// needs at least BENCHMARK_MIN_VENUES venues. A rate of exactly 0 is no
// reading: CoinGecko reports 0 for venues that don't publish funding (37 of
// dYdX's 41 markets and 33 of Bitfinex's 57 on 10 Dec 2026, against none on
// Hyperliquid, Kraken or WhiteBIT), and two such zeros in the middle of SOL's
// split rates made its median read 0.0%. Pure.
import { fundingAprFromHourlyRate, median } from "@/lib/math";

/** Fewer venues than this and there is no median. */
export const BENCHMARK_MIN_VENUES = 3;

/** The market median for one coin: funding APR, and how many venues it was taken across. */
export type Benchmark = { medianApr: number; venues: number };

type MedianMarket = { asset: string; venue: string; hourlyRate: number; openInterestUsd: number; lowPrecision: boolean };
type MedianVenue = { id: string; type: string; status: string };

/** The median funding APR per asset key across ranked non-Solana venues; assets under the venue minimum are left out. */
export function marketMedians(markets: readonly MedianMarket[], venues: readonly MedianVenue[]): Record<string, Benchmark> {
  const ranked = new Set(venues.filter((v) => v.type !== "solana" && v.status === "ranked").map((v) => v.id));
  const deepest = new Map<string, Map<string, MedianMarket>>();
  for (const m of markets) {
    if (!ranked.has(m.venue) || m.lowPrecision || m.hourlyRate === 0) continue;
    const byVenue = deepest.get(m.asset) ?? new Map<string, MedianMarket>();
    const current = byVenue.get(m.venue);
    if (!current || m.openInterestUsd > current.openInterestUsd) byVenue.set(m.venue, m);
    deepest.set(m.asset, byVenue);
  }
  const out: Record<string, Benchmark> = {};
  for (const [asset, byVenue] of deepest) {
    if (byVenue.size < BENCHMARK_MIN_VENUES) continue;
    const apr = median([...byVenue.values()].map((m) => fundingAprFromHourlyRate(m.hourlyRate)));
    if (apr !== null) out[asset] = { medianApr: apr, venues: byVenue.size };
  }
  return out;
}
