// Other venues' markets on the coins Phoenix lists, from CoinGecko's
// /derivatives tickers: the inputs of the "Will it last" market median
// (src/lib/benchmark.ts) and of the hourly funding record (funding_weeks).
// Pure: src/lib/market-data.ts and src/lib/refresh.ts load the inputs.
import { assetKeyFor } from "@/lib/asset-match";
import type { PerpTicker } from "@/lib/coingecko";
import { intervalFor, type StoredIntervals } from "@/lib/funding-intervals";
import { hourlyRateFromPercent, isQuantised } from "@/lib/math";
import { isSolanaVenue, SPOT_PERP_VENUE_ID, VENUES, venueById, type Venue, type VenueType } from "@/lib/venues";

/** The step some venues round their own funding rates to, in percent (Lighter, Lighter on Robinhood Chain, Extended). */
export const FUNDING_ROUNDING_PERCENT = 0.0001;

/**
 * Whether a venue's rates count: its funding interval isn't verified, its
 * hourly rates are rounded, or CoinGecko has no perps with a funding rate for
 * it right now.
 */
export type VenueStatus = "ranked" | "intervalUnverified" | "lowPrecision" | "noData";

export type OtherVenueMarket = {
  /** Asset key, e.g. "coin:solana" or "rwa:apple". */
  asset: string;
  venue: string;
  symbol: string;
  /** Funding as a fraction per hour, from the market's own interval. */
  hourlyRate: number;
  openInterestUsd: number;
  /** An hourly rate the venue rounds to 0.0001%. */
  lowPrecision: boolean;
};

export type OtherVenues = {
  markets: OtherVenueMarket[];
  venues: { id: string; type: VenueType; status: VenueStatus }[];
};

/** Venues whose rates all sit on the 0.0001% grid: the venue rounds them, so an hourly rate is no finer than ±0.44% APR. */
function roundedVenues(tickers: readonly PerpTicker[]): Set<string> {
  const byVenue = new Map<string, number[]>();
  for (const t of tickers) byVenue.set(t.venueId, [...(byVenue.get(t.venueId) ?? []), t.fundingRatePercent]);
  return new Set([...byVenue].filter(([, rates]) => isQuantised(rates, FUNDING_ROUNDING_PERCENT)).map(([id]) => id));
}

function venueStatus(venue: Venue, intervals: StoredIntervals, rounded: ReadonlySet<string>, hasData: boolean): VenueStatus {
  if (!hasData) return "noData";
  if (venue.interval.kind === "unverified") return "intervalUnverified";
  if (venue.interval.kind === "perMarket" && !intervals.venues.has(venue.id)) return "intervalUnverified";
  if (venue.interval.kind === "fixed" && venue.interval.hours <= 1 && rounded.has(venue.id)) return "lowPrecision";
  return "ranked";
}

/**
 * Every other venue's market on an asset a Phoenix market lists (matched on
 * CoinGecko ids by assetKeyFor) whose funding interval is verified, with its
 * hourly rate, and each other venue's status.
 */
export function otherVenueMarkets(input: {
  /** The Solana venues' markets; only Phoenix's assets count. */
  solanaMarkets: readonly { venue: { id: string }; asset: { key: string } }[];
  /** CoinGecko tickers on the venues that aren't Solana venues. */
  tickers: readonly PerpTicker[];
  intervals: StoredIntervals;
}): OtherVenues {
  const phoenixAssets = new Set(input.solanaMarkets.filter((m) => m.venue.id === SPOT_PERP_VENUE_ID).map((m) => m.asset.key));
  const rounded = roundedVenues(input.tickers);
  const markets: OtherVenueMarket[] = [];
  for (const t of input.tickers) {
    const venue = venueById(t.venueId);
    const key = assetKeyFor(t);
    if (!venue || isSolanaVenue(venue.id) || !key || !phoenixAssets.has(key)) continue;
    const interval = intervalFor(venue, t.symbol, input.intervals);
    if (!interval) continue;
    markets.push({
      asset: key,
      venue: venue.id,
      symbol: t.symbol,
      hourlyRate: hourlyRateFromPercent(t.fundingRatePercent, interval.hours),
      openInterestUsd: t.openInterestUsd,
      lowPrecision: interval.hours <= 1 && rounded.has(venue.id),
    });
  }
  const withData = new Set(input.tickers.map((t) => t.venueId));
  const venues = VENUES.filter((v) => !isSolanaVenue(v.id)).map((v) => ({
    id: v.id,
    type: v.type,
    status: venueStatus(v, input.intervals, rounded, withData.has(v.id)),
  }));
  return { markets, venues };
}
