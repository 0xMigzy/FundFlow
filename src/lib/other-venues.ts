// Other venues' markets on the assets the Solana venues (Phoenix, BULK,
// Backpack, Pacifica: Scan's supported hedge venues) list, from CoinGecko's
// /derivatives tickers: the inputs of the market median (src/lib/benchmark.ts),
// of Scan's route legs (src/lib/scan-routes.ts) and of the hourly funding
// record (funding_weeks). Pure: src/lib/market-data.ts, src/lib/scan-data.ts
// and src/lib/refresh.ts load the inputs.
import { assetKeyFor } from "@/lib/asset-match";
import type { PerpTicker } from "@/lib/coingecko";
import { intervalFor, type StoredIntervals } from "@/lib/funding-intervals";
import { hourlyRateFromPercent, isQuantised } from "@/lib/math";
import { routeAssetKey } from "@/lib/scan-routes";
import { isSolanaVenue, VENUES, venueById, type Venue, type VenueType } from "@/lib/venues";

/** The step some venues round their own funding rates to, in percent (Lighter, Lighter on Robinhood Chain, Extended). */
export const FUNDING_ROUNDING_PERCENT = 0.0001;

/**
 * Whether a venue's rates count: its funding interval isn't verified, its
 * hourly rates are rounded, or CoinGecko has no perps with a funding rate for
 * it right now.
 */
export type VenueStatus = "ranked" | "intervalUnverified" | "lowPrecision" | "noData";

export type OtherVenueMarket = {
  /** Asset key from the ticker's own CoinGecko ids, e.g. "coin:solana" or "rwa:apple" (the market median's key). */
  asset: string;
  /** The asset a route leg trades, contract multipliers resolved (Binance 1000BONKUSDT's "coin:1000bonk" is "coin:bonk"); null when unconfirmed. */
  routeAsset: string | null;
  venue: string;
  symbol: string;
  /** Funding as a fraction per hour, from the market's own interval. */
  hourlyRate: number;
  /** Funding as a fraction per settlement interval, as the venue reports it. */
  ratePerInterval: number;
  intervalHours: number;
  /** This market's taker fee in bps. */
  takerFeeBps: number;
  openInterestUsd: number;
  volume24hUsd: number;
  spreadPercent: number | null;
  /** CoinGecko's last price of one contract (multiplier included); null when unknown. */
  priceUsd: number | null;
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
 * Every other venue's market on an asset a Solana venue lists (matched on
 * CoinGecko ids: the ticker's own asset key, or its route asset key with the
 * contract multiplier resolved) whose funding interval is verified, with its
 * hourly rate, and each other venue's status. A market only ever counts
 * toward the median of its own asset key, so adding assets never changes
 * another asset's median.
 */
export function otherVenueMarkets(input: {
  /** The Solana venues' markets. */
  solanaMarkets: readonly { venue: { id: string }; symbol: string; asset: { key: string } }[];
  /** CoinGecko tickers on the venues that aren't Solana venues. */
  tickers: readonly PerpTicker[];
  intervals: StoredIntervals;
}): OtherVenues {
  const listed = new Set(input.solanaMarkets.map((m) => m.asset.key));
  const routed = new Set(input.solanaMarkets.flatMap((m) => routeAssetKey(m.asset.key, m.symbol) ?? []));
  const rounded = roundedVenues(input.tickers);
  const markets: OtherVenueMarket[] = [];
  for (const t of input.tickers) {
    const venue = venueById(t.venueId);
    const key = assetKeyFor(t);
    if (!venue || isSolanaVenue(venue.id) || !key) continue;
    const routeAsset = routeAssetKey(key, t.symbol);
    if (!listed.has(key) && !(routeAsset && routed.has(routeAsset))) continue;
    const interval = intervalFor(venue, t.symbol, input.intervals);
    if (!interval) continue;
    markets.push({
      asset: key,
      routeAsset,
      venue: venue.id,
      symbol: t.symbol,
      hourlyRate: hourlyRateFromPercent(t.fundingRatePercent, interval.hours),
      ratePerInterval: t.fundingRatePercent / 100,
      intervalHours: interval.hours,
      takerFeeBps: interval.takerFeeBps,
      openInterestUsd: t.openInterestUsd,
      volume24hUsd: t.volume24hUsd,
      spreadPercent: t.spreadPercent,
      priceUsd: t.priceUsd,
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
