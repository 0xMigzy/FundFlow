// Pure functions that turn CoinGecko tickers into what Discover shows.
// No network access here; src/lib/discover.ts loads the inputs.
import type { AssetInfo, PerpTicker, RwaInfo } from "@/lib/coingecko";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  aprChangePoints,
  breakEvenDays,
  dailyFundingUsd,
  fundingAprFromHourlyRate,
  fundingFlipped,
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  mean,
  netApr,
  netExposureUsd,
  roundTripCostUsd,
  shareOfMax,
  spotPerpFeesUsd,
  spreadApr,
  spreadPerDayUsd,
} from "@/lib/math";
import { snapshotKey } from "@/lib/snapshot-store";
import {
  HOLD_DAYS,
  MIN_OPEN_INTEREST_USD,
  MIN_VOLUME_24H_USD,
  PERP_PERP_SIZE_USD,
  SOLANA_VENUES,
  SPOT_PERP_SIZE_USD,
  type Venue,
  venueById,
} from "@/lib/venues";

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

export type Market = {
  venue: Venue;
  /** Venue's market symbol, e.g. "JUP-PERP_USDC". */
  symbol: string;
  asset: Asset;
  hourlyRate: number;
  apr: number;
  spreadPercent: number | null;
  /** Deep enough (open interest and 24h volume) to be suggested. */
  eligible: boolean;
};

/** Joins tickers with CoinGecko asset data. Tickers without a known asset (no logo) are dropped. */
export function toMarkets(
  tickers: readonly PerpTicker[],
  coins: Record<string, AssetInfo>,
  rwas: Record<string, RwaInfo>
): Market[] {
  const markets: Market[] = [];
  for (const t of tickers) {
    const venue = venueById(t.venueId);
    if (!venue) continue;
    let asset: Asset | null = null;
    const rwa = t.rwaId ? rwas[t.rwaId] : undefined;
    const coin = t.coinId ? coins[t.coinId] : undefined;
    if (rwa && t.rwaId) {
      asset = { key: `rwa:${t.rwaId}`, kind: "rwa", id: t.rwaId, ...rwa };
    } else if (coin && t.coinId) {
      asset = { key: `coin:${t.coinId}`, kind: "coin", id: t.coinId, ...coin, assetType: null };
    }
    if (!asset) continue;
    const hourlyRate = hourlyRateFromPercent(t.fundingRatePercent, venue.fundingIntervalHours);
    markets.push({
      venue,
      symbol: t.symbol,
      asset,
      hourlyRate,
      apr: fundingAprFromHourlyRate(hourlyRate),
      spreadPercent: t.spreadPercent,
      eligible: t.openInterestUsd >= MIN_OPEN_INTEREST_USD && t.volume24hUsd >= MIN_VOLUME_24H_USD,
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
// Venues

export type VenueSummary = { id: string; name: string; logo: string | null; live: boolean };

export function summarizeVenues(markets: readonly Market[], logos: Record<string, string>): VenueSummary[] {
  return SOLANA_VENUES.map((v) => ({
    id: v.id,
    name: v.name,
    logo: logos[v.id] ?? null,
    live: markets.some((m) => m.venue.id === v.id),
  }));
}

// ---------------------------------------------------------------------------
// Spot + perp: buy the coin on Jupiter, short its perp

/** Coins Jupiter can trade whose perp pays shorts, best venue each, highest first. */
export function spotPerpCandidates(
  markets: readonly Market[],
  limit: number,
  tradableOnSolana: (coinId: string) => boolean
): Market[] {
  const usable = markets.filter(
    (m) =>
      m.eligible &&
      m.asset.kind === "coin" &&
      !m.venue.hasBorrowFee &&
      m.apr > 0 &&
      tradableOnSolana(m.asset.id)
  );
  return bestPerAsset(usable).sort(byAprDesc).slice(0, limit);
}

export type SpotPerpPick = {
  market: Market;
  amountUsd: number;
  dailyUsd: number;
  spotCostUsd: number;
  feesUsd: number;
  breakEvenDays: number | null;
  netApr: number;
};

/** Prices a spot + perp hedge given what Jupiter would return for a spot round trip. */
export function evaluateSpotPerp(market: Market, spotReturnUsd: number): SpotPerpPick {
  const amountUsd = SPOT_PERP_SIZE_USD;
  const spotCostUsd = roundTripCostUsd(amountUsd, spotReturnUsd);
  const feesUsd = spotPerpFeesUsd({
    amountUsd,
    perpTakerFeeBps: market.venue.takerFeeBps,
    perpSpreadPercent: market.spreadPercent ?? 0,
    spotRoundTripUsd: spotCostUsd,
  });
  const dailyUsd = dailyFundingUsd(amountUsd, market.hourlyRate);
  return {
    market,
    amountUsd,
    dailyUsd,
    spotCostUsd,
    feesUsd,
    breakEvenDays: breakEvenDays(feesUsd, dailyUsd),
    netApr: netApr({ amountUsd, hourlyRate: market.hourlyRate, feesUsd, holdDays: HOLD_DAYS }),
  };
}

/** The best hedge that still pays after fees, or null. */
export function bestSpotPerp(picks: readonly SpotPerpPick[]): SpotPerpPick | null {
  const paying = picks.filter((p) => p.netApr > 0).sort((a, b) => b.netApr - a.netApr);
  return paying[0] ?? null;
}

// ---------------------------------------------------------------------------
// Perp + perp: short where funding is high, long where it is low

export type PerpPerpPick = {
  asset: Asset;
  short: Market;
  long: Market;
  spreadApr: number;
  sizeUsd: number;
  dailyUsd: number;
};

export function bestPerpPerp(markets: readonly Market[]): PerpPerpPick | null {
  const byAsset = new Map<string, Market[]>();
  for (const m of markets) {
    if (!m.eligible || m.venue.hasBorrowFee) continue;
    byAsset.set(m.asset.key, [...(byAsset.get(m.asset.key) ?? []), m]);
  }
  let best: PerpPerpPick | null = null;
  for (const group of byAsset.values()) {
    const sorted = [...group].sort(byAprDesc);
    const short = sorted[0];
    const long = sorted.findLast((m) => m.venue.id !== short.venue.id);
    if (!long) continue;
    const spread = spreadApr(short.apr, long.apr);
    if (spread > 0 && (!best || spread > best.spreadApr)) {
      best = {
        asset: short.asset,
        short,
        long,
        spreadApr: spread,
        sizeUsd: PERP_PERP_SIZE_USD,
        dailyUsd: spreadPerDayUsd(PERP_PERP_SIZE_USD, spread),
      };
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// TradFi: stocks, ETFs and commodities

export type TradfiPick = {
  market: Market;
  amountUsd: number;
  dailyUsd: number;
  /** True or false for stocks and ETFs; null when US market hours don't apply. */
  marketClosed: boolean | null;
};

export function bestTradfi(markets: readonly Market[], now: Date): TradfiPick | null {
  const usable = markets.filter((m) => m.eligible && m.asset.kind === "rwa" && !m.venue.hasBorrowFee && m.apr > 0);
  const market = usable.sort(byAprDesc)[0];
  if (!market) return null;
  const equity = market.asset.assetType === "stock" || market.asset.assetType === "etf";
  return {
    market,
    amountUsd: SPOT_PERP_SIZE_USD,
    dailyUsd: dailyFundingUsd(SPOT_PERP_SIZE_USD, market.hourlyRate),
    marketClosed: equity ? !isUsStockMarketOpen(now) : null,
  };
}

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
// Biggest moves today

export type Move = { market: Market; thenApr: number; changePoints: number; flipped: boolean };

/** Largest changes against a snapshot from about a day ago (rates keyed by venue and symbol). */
export function biggestMoves(
  markets: readonly Market[],
  dayAgoRates: Record<string, number>,
  limit: number
): Move[] {
  const moves: Move[] = [];
  for (const m of markets) {
    if (!m.eligible) continue;
    const then = dayAgoRates[snapshotKey(m.venue.id, m.symbol)];
    if (then === undefined) continue;
    const thenApr = fundingAprFromHourlyRate(hourlyRateFromPercent(then, m.venue.fundingIntervalHours));
    const changePoints = aprChangePoints(m.apr, thenApr);
    if (Math.abs(changePoints) < 1) continue;
    moves.push({ market: m, thenApr, changePoints, flipped: fundingFlipped(m.apr, thenApr) });
  }
  return moves.sort((a, b) => Math.abs(b.changePoints) - Math.abs(a.changePoints)).slice(0, limit);
}

// ---------------------------------------------------------------------------
// How it works, filled in from the top spot + perp hedge

export type HowItWorksFigures = {
  asset: Asset;
  /** The coin's funding on each Solana venue, highest first (up to three). */
  rates: { venue: Venue; apr: number; share: number }[];
  hedge: { spotUsd: number; perpUsd: number; exposureUsd: number; perp: Market };
  week: { cumulativeUsd: number[]; earnedUsd: number; feesUsd: number; netUsd: number };
};

export function howItWorksFigures(pick: SpotPerpPick, markets: readonly Market[]): HowItWorksFigures {
  const sameAsset = markets.filter((m) => m.asset.key === pick.market.asset.key);
  const perVenue = new Map<string, Market>();
  for (const m of sameAsset) {
    const current = perVenue.get(m.venue.id);
    if (!current || m.apr > current.apr) perVenue.set(m.venue.id, m);
  }
  const venues = [...perVenue.values()].sort(byAprDesc).slice(0, 3);
  const maxApr = venues[0]?.apr ?? 0;
  const days = Array.from({ length: HOLD_DAYS }, (_, i) => i + 1);
  const cumulativeUsd = days.map((d) => fundingOverDaysUsd(pick.amountUsd, pick.market.hourlyRate, d));
  const earnedUsd = cumulativeUsd[cumulativeUsd.length - 1];
  return {
    asset: pick.market.asset,
    rates: venues.map((m) => ({ venue: m.venue, apr: m.apr, share: shareOfMax(m.apr, maxApr) })),
    hedge: {
      spotUsd: pick.amountUsd,
      perpUsd: pick.amountUsd,
      exposureUsd: netExposureUsd(pick.amountUsd, pick.amountUsd),
      perp: pick.market,
    },
    week: { cumulativeUsd, earnedUsd, feesUsd: pick.feesUsd, netUsd: earnedUsd - pick.feesUsd },
  };
}
