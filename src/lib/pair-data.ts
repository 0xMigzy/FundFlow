// Perp + perp's data: every market that can be a pair leg, the candidate
// pairs (each with a Solana leg) and what the venue picker shows per venue.
// Pure: src/lib/market-data.ts loads the inputs.
import { assetKeyFor, rwaIdsBySymbol } from "@/lib/asset-match";
import type { PerpTicker } from "@/lib/coingecko";
import type { Market } from "@/lib/discover-model";
import { intervalFor, type StoredIntervals } from "@/lib/funding-intervals";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import { hourlyRateFromPercent, isQuantised } from "@/lib/math";
import { pairCandidates, type PairAsset, type PairMarket, type PairUniverse, type PairVenue } from "@/lib/scanner-model";
import { isSolanaVenue, VENUES, venueById, type Venue } from "@/lib/venues";

/** The step some venues round their own funding rates to, in percent (Lighter, Lighter on Robinhood Chain, Extended). */
export const FUNDING_ROUNDING_PERCENT = 0.0001;

/**
 * Why a venue's markets aren't ranked: its funding interval isn't verified,
 * its hourly rates are rounded (shown, but never ranked at the top), or
 * CoinGecko has no perps with a funding rate for it right now.
 */
export type VenueStatus = "ranked" | "intervalUnverified" | "lowPrecision" | "noData";

export const VENUE_STATUS_LABEL: Record<Exclude<VenueStatus, "ranked">, string> = {
  intervalUnverified: "Not ranked: interval unverified",
  lowPrecision: "Low precision (venue rounding)",
  noData: "Not ranked: no data from CoinGecko",
};

export type PairVenueInfo = PairVenue & {
  status: VenueStatus;
  /** Open interest across all the venue's perps on CoinGecko. */
  openInterestUsd: number;
  /** Markets that can be a pair leg (on a coin a Solana venue lists, with a verified interval). */
  markets: number;
  /** Perps on coins a Solana venue lists whose interval or fee isn't verified, so they aren't paired. */
  unverifiedMarkets: number;
};

export type PairData = {
  /** When the Solana venues' rates were read; other venues refresh every 10 minutes (`otherFetchedAt`). */
  fetchedAt: number;
  otherFetchedAt: number;
  venues: PairVenueInfo[];
  universe: PairUniverse;
};

const isEquity = (assetType: string | null) => assetType === "stock" || assetType === "etf";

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
  if (venue.type !== "solana" && venue.interval.kind === "fixed" && venue.interval.hours <= 1 && rounded.has(venue.id)) return "lowPrecision";
  return "ranked";
}

export function buildPairData(input: {
  /** Solana venues' markets (their rates from the venues' own APIs). */
  solanaMarkets: readonly Market[];
  fetchedAt: number;
  /** CoinGecko tickers on the other 30 venues. */
  otherTickers: readonly PerpTicker[];
  otherFetchedAt: number;
  intervals: StoredIntervals;
  logos: Record<string, string>;
  /** Each market's last 168 hourly rates, keyed by historyKey. */
  weeks: Record<string, readonly (number | null)[]>;
  now: Date;
}): PairData {
  const usOpen = isUsStockMarketOpen(input.now);
  const assets: Record<string, PairAsset> = {};
  const markets: PairMarket[] = [];
  for (const m of input.solanaMarkets) {
    const { key, kind, symbol, name, image, assetType } = m.asset;
    assets[key] ??= { key, kind, symbol, name, image, marketClosed: isEquity(assetType) ? !usOpen : null };
    markets.push({
      asset: key,
      venue: m.venue.id,
      symbol: m.symbol,
      hourlyRate: m.hourlyRate,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.volume24hUsd,
      spreadPercent: m.spreadPercent,
      priceUsd: m.priceUsd,
      lowPrecision: false,
      takerFeeBps: m.venue.takerFeeBps,
    });
  }

  // Stocks other venues list without an rwa_id are matched on their base symbol.
  const rwaBySymbol = rwaIdsBySymbol(
    Object.fromEntries(Object.values(assets).flatMap((a) => (a.kind === "rwa" ? [[a.key.slice(4), a.symbol]] : [])))
  );
  const rounded = roundedVenues(input.otherTickers);
  const unverified = new Map<string, number>();
  for (const t of input.otherTickers) {
    const venue = venueById(t.venueId);
    const key = assetKeyFor(t, rwaBySymbol);
    if (!venue || !key || !assets[key]) continue;
    const interval = intervalFor(venue, t.symbol, input.intervals);
    if (!interval) {
      unverified.set(venue.id, (unverified.get(venue.id) ?? 0) + 1);
      continue;
    }
    markets.push({
      asset: key,
      venue: venue.id,
      symbol: t.symbol,
      hourlyRate: hourlyRateFromPercent(t.fundingRatePercent, interval.hours),
      openInterestUsd: t.openInterestUsd,
      volume24hUsd: t.volume24hUsd,
      spreadPercent: t.spreadPercent,
      priceUsd: t.priceUsd,
      lowPrecision: interval.hours <= 1 && rounded.has(venue.id),
      takerFeeBps: interval.takerFeeBps,
    });
  }

  const openInterest = new Map<string, number>();
  for (const t of [...input.otherTickers, ...input.solanaMarkets.map((m) => ({ venueId: m.venue.id, openInterestUsd: m.openInterestUsd }))]) {
    openInterest.set(t.venueId, (openInterest.get(t.venueId) ?? 0) + t.openInterestUsd);
  }
  const venues: PairVenueInfo[] = VENUES.map((v) => ({
    id: v.id,
    name: v.name,
    type: v.type,
    logo: input.logos[v.id] ?? null,
    takerFeeBps: v.takerFeeBps,
    status: venueStatus(v, input.intervals, rounded, openInterest.has(v.id)),
    openInterestUsd: openInterest.get(v.id) ?? 0,
    markets: markets.filter((m) => m.venue === v.id).length,
    unverifiedMarkets: unverified.get(v.id) ?? 0,
  }));

  return {
    fetchedAt: input.fetchedAt,
    otherFetchedAt: input.otherFetchedAt,
    venues,
    universe: { assets, markets, candidates: pairCandidates(markets, isSolanaVenue, input.weeks) },
  };
}
