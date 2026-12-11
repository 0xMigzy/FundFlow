// Pure functions that turn CoinGecko tickers into the markets Earn and Scan
// show. No network access here; src/lib/market-data.ts loads the inputs.
import type { AssetInfo, RwaInfo } from "@/lib/coingecko";
import type { IntervalTicker } from "@/lib/funding-intervals";
import { fundingAprFromHourlyRate, hourlyRateFromPercent } from "@/lib/math";
import { LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD } from "@/lib/grades";
import { venueById, type VenueId, type VenueType } from "@/lib/venues";

export type Asset = {
  /** Unique across coins and real-world assets, e.g. "coin:solana", "rwa:nvidia". */
  key: string;
  kind: "coin" | "rwa";
  id: string;
  symbol: string;
  name: string;
  image: string;
  /** stock, etf or commodity for real-world assets. */
  assetType: string | null;
};

/** A market's venue: plain data, so markets can be cached and sent to the browser. */
export type MarketVenue = {
  id: VenueId;
  name: string;
  type: VenueType;
  /** This market's taker fee in bps (the venue's base fee unless the venue sets it per market). */
  takerFeeBps: number;
};

export type Market = {
  venue: MarketVenue;
  /** Venue's market symbol, e.g. "JUP-PERP_USDC". */
  symbol: string;
  asset: Asset;
  hourlyRate: number;
  /** Hours one funding rate covers on this market. */
  intervalHours: number;
  apr: number;
  spreadPercent: number | null;
  openInterestUsd: number;
  volume24hUsd: number;
  priceUsd: number | null;
  /** Deep enough (the liquidity check's open interest and 24h volume minimums) to be suggested. */
  eligible: boolean;
};

/** Joins Solana venues' tickers with CoinGecko asset data. Other venues' tickers and tickers without a known asset (no logo) are dropped. */
export function toMarkets(
  tickers: readonly IntervalTicker[],
  coins: Record<string, AssetInfo>,
  rwas: Record<string, RwaInfo>
): Market[] {
  const markets: Market[] = [];
  for (const t of tickers) {
    const venue = venueById(t.venueId);
    if (!venue || venue.type !== "solana") continue;
    let asset: Asset | null = null;
    const rwa = t.rwaId ? rwas[t.rwaId] : undefined;
    const coin = t.coinId ? coins[t.coinId] : undefined;
    if (rwa && t.rwaId) {
      asset = { key: `rwa:${t.rwaId}`, kind: "rwa", id: t.rwaId, ...rwa };
    } else if (coin && t.coinId) {
      asset = { key: `coin:${t.coinId}`, kind: "coin", id: t.coinId, ...coin, assetType: null };
    }
    if (!asset) continue;
    const hourlyRate = hourlyRateFromPercent(t.fundingRatePercent, t.fundingIntervalHours);
    markets.push({
      venue: { id: venue.id, name: venue.name, type: venue.type, takerFeeBps: t.takerFeeBps },
      symbol: t.symbol,
      asset,
      hourlyRate,
      intervalHours: t.fundingIntervalHours,
      apr: fundingAprFromHourlyRate(hourlyRate),
      spreadPercent: t.spreadPercent,
      openInterestUsd: t.openInterestUsd,
      volume24hUsd: t.volume24hUsd,
      priceUsd: t.priceUsd,
      eligible:
        t.openInterestUsd >= LIQUIDITY_MIN_OPEN_INTEREST_USD && t.volume24hUsd >= LIQUIDITY_MIN_VOLUME_24H_USD,
    });
  }
  return markets;
}

/** Earn, its search pre-filled with this coin. */
export const earnHref = (symbol: string) => `/earn?coin=${encodeURIComponent(symbol)}`;
