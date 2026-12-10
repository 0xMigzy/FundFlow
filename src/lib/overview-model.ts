// Pure functions that turn CoinGecko tickers into what Overview and Scan show.
// No network access here; src/lib/overview.ts loads the inputs.
import type { AssetInfo, RwaInfo } from "@/lib/coingecko";
import type { IntervalTicker } from "@/lib/funding-intervals";
import {
  bpsOfUsd,
  fundingAprFromHourlyRate,
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  mean,
  standardCapitalUsd,
  usdcMarginUsd,
  netExposureUsd,
  shareOfMax,
} from "@/lib/math";
import { LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD } from "@/lib/grades";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS, SPOT_PERP_SIZE_USD, venueById, type VenueId, type VenueType } from "@/lib/venues";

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

/** Highest-paying market per asset. */
function bestPerAsset(markets: readonly Market[]): Market[] {
  const best = new Map<string, Market>();
  for (const m of markets) {
    const current = best.get(m.asset.key);
    if (!current || m.apr > current.apr) best.set(m.asset.key, m);
  }
  return [...best.values()];
}

const byAprDesc = (a: Market, b: Market) => b.apr - a.apr;

// ---------------------------------------------------------------------------
// Where funding is highest

export type CategoryDef = { name: string; coinIds: readonly string[] } | { name: string; realWorldAssets: true };

export type CategorySummary = {
  name: string;
  averageApr: number | null;
  /** Top three coins: each at its best venue. */
  top: Market[];
};

export function summarizeCategories(
  markets: readonly Market[],
  defs: readonly CategoryDef[]
): CategorySummary[] {
  const eligible = markets.filter((m) => m.eligible);
  const summaries = defs.map((def) => {
    const inCategory =
      "realWorldAssets" in def
        ? eligible.filter((m) => m.asset.kind === "rwa")
        : eligible.filter((m) => m.asset.kind === "coin" && def.coinIds.includes(m.asset.id));
    const best = bestPerAsset(inCategory).sort(byAprDesc);
    return { name: def.name, averageApr: mean(best.map((m) => m.apr)), top: best.slice(0, 3) };
  });
  return summaries.sort((a, b) => (b.averageApr ?? -Infinity) - (a.averageApr ?? -Infinity));
}

// ---------------------------------------------------------------------------
// How it works, filled in from Earn's best hedge

export type HowItWorksFigures = {
  /** The coin's funding on each Solana venue, highest first (up to three); at least the hedge's Phoenix rate. */
  rates: { venue: { id: string; name: string }; apr: number; share: number }[];
  /** The one-transaction legs on SPOT_PERP_SIZE_USD. */
  hedge: { spotUsd: number; perpUsd: number; marginUsd: number; capitalUsd: number; feesUsd: number; exposureUsd: number };
  week: { cumulativeUsd: number[]; earnedUsd: number; feesUsd: number; netUsd: number };
};

export function howItWorksFigures(row: Pick<SpotRow, "asset" | "venue" | "apr" | "hourlyRate" | "feesBps">, markets: readonly Market[]): HowItWorksFigures {
  const perVenue = new Map<string, { venue: { id: string; name: string }; apr: number }>();
  for (const m of markets) {
    if (m.asset.key !== row.asset.key) continue;
    const current = perVenue.get(m.venue.id);
    if (!current || m.apr > current.apr) perVenue.set(m.venue.id, { venue: { id: m.venue.id, name: m.venue.name }, apr: m.apr });
  }
  // The hedge's own Phoenix market is always shown at the rate the hedge earns.
  perVenue.set(row.venue.id, { venue: { id: row.venue.id, name: row.venue.name }, apr: row.apr });
  const venues = [...perVenue.values()].sort((a, b) => b.apr - a.apr).slice(0, 3);
  const maxApr = venues[0].apr;
  const amountUsd = SPOT_PERP_SIZE_USD;
  const feesUsd = bpsOfUsd(amountUsd, row.feesBps);
  const capitalUsd = standardCapitalUsd(amountUsd);
  const days = Array.from({ length: HOLD_DAYS }, (_, i) => i + 1);
  const cumulativeUsd = days.map((d) => fundingOverDaysUsd(amountUsd, row.hourlyRate, d));
  const earnedUsd = cumulativeUsd[cumulativeUsd.length - 1];
  return {
    rates: venues.map((v) => ({ ...v, share: shareOfMax(v.apr, maxApr) })),
    hedge: {
      spotUsd: amountUsd,
      perpUsd: amountUsd,
      marginUsd: usdcMarginUsd(amountUsd),
      capitalUsd,
      feesUsd,
      exposureUsd: netExposureUsd(amountUsd, amountUsd),
    },
    week: { cumulativeUsd, earnedUsd, feesUsd, netUsd: earnedUsd - feesUsd },
  };
}

/** Earn, its search pre-filled with this coin. */
export const earnHref = (symbol: string) => `/earn?coin=${encodeURIComponent(symbol)}`;
