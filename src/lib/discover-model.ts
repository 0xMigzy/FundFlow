// Pure functions that turn CoinGecko tickers into what Earn shows.
// No network access here; src/lib/discover.ts loads the inputs.
import type { DayAgo } from "@/lib/day-ago";
import type { AssetInfo, RwaInfo } from "@/lib/coingecko";
import type { IntervalTicker } from "@/lib/funding-intervals";
import type { HedgeKind } from "@/lib/hedge-row";
import {
  aprChangePoints,
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  fundingAprFromHourlyRate,
  fundingFlipped,
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  mean,
  hedgeReturn,
  standardCapitalUsd,
  netExposureUsd,
  shareOfMax,
} from "@/lib/math";
import { LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD } from "@/lib/grades";
import { snapshotKey } from "@/lib/snapshot-store";
import { HOLD_DAYS, SOLANA_VENUES, SPOT_PERP_SIZE_USD, venueById, type VenueId, type VenueType } from "@/lib/venues";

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
// Hedges: buy the coin on Jupiter, short its perp on Phoenix

export type SpotPerpPick = {
  market: Market;
  amountUsd: number;
  dailyUsd: number;
  feesUsd: number;
  breakEvenDays: number | null;
  netApr: number;
  /** Net yearly return on the spot plus the same in USDC margin. */
  returnOnCapital: number | null;
};

const pickReturn = (r: ReturnType<typeof hedgeReturn>) => ({ netApr: r.netApr, returnOnCapital: r.returnOnCapital });

/** A spot + perp hedge on $1,000 given its total costs in bps (see scanner-model's feesBps). */
export function toSpotPerpPick(market: Market, feesBps: number): SpotPerpPick {
  const amountUsd = SPOT_PERP_SIZE_USD;
  const feesUsd = bpsOfUsd(amountUsd, feesBps);
  const dailyUsd = dailyFundingUsd(amountUsd, market.hourlyRate);
  return {
    market,
    amountUsd,
    dailyUsd,
    feesUsd,
    breakEvenDays: breakEvenDays(feesUsd, dailyUsd),
    ...pickReturn(hedgeReturn({ amountUsd, hourlyRate: market.hourlyRate, stakingYield: null, feesUsd, capitalUsd: standardCapitalUsd(amountUsd), holdDays: HOLD_DAYS })),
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

/** `hoursAgo` and `source` say what the rate now is compared with (see src/lib/day-ago.ts). */
export type Move = { market: Market; thenApr: number; changePoints: number; flipped: boolean; hoursAgo: number; source: DayAgo["source"] };

/** Largest changes against each market's rate about a day ago (keyed by venue and symbol); markets without one are left out. */
export function biggestMoves(markets: readonly Market[], dayAgo: Record<string, DayAgo>, limit: number): Move[] {
  const moves: Move[] = [];
  for (const m of markets) {
    if (!m.eligible) continue;
    const then = dayAgo[snapshotKey(m.venue.id, m.symbol)];
    if (then === undefined) continue;
    const thenApr = fundingAprFromHourlyRate(then.hourlyRate);
    const changePoints = aprChangePoints(m.apr, thenApr);
    if (Math.abs(changePoints) < 1) continue;
    moves.push({ market: m, thenApr, changePoints, flipped: fundingFlipped(m.apr, thenApr), hoursAgo: then.hoursAgo, source: then.source });
  }
  return moves.sort((a, b) => Math.abs(b.changePoints) - Math.abs(a.changePoints)).slice(0, limit);
}

// ---------------------------------------------------------------------------
// How it works, filled in from the top USDC-margin hedge

export type HowItWorksFigures = {
  asset: Asset;
  /** The coin's funding on each Solana venue, highest first (up to three). */
  rates: { venue: MarketVenue; apr: number; share: number }[];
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

// ---------------------------------------------------------------------------
// Earn's hero: the best staked hedge

/** What the hero pick reads from a hedge row (a SpotRow). */
type HeroCandidate = { kind: HedgeKind; returnOnCapital: number | null; marginOption: { buildable: boolean } | null };

/**
 * The staked hedge (JitoSOL, hSOL… as margin) Earn leads with: the highest
 * return on capital among those that pay after fees and FundFlow can build;
 * when none can be built yet, the highest among those that pay. Null when no
 * staked hedge pays.
 */
export function earnHeroRow<R extends HeroCandidate>(rows: readonly R[]): R | null {
  let best: R | null = null;
  let bestBuildable: R | null = null;
  for (const r of rows) {
    if (r.kind !== "staked" || r.returnOnCapital === null || r.returnOnCapital <= 0) continue;
    if (!best || r.returnOnCapital > best.returnOnCapital!) best = r;
    if (r.marginOption?.buildable && (!bestBuildable || r.returnOnCapital > bestBuildable.returnOnCapital!)) bestBuildable = r;
  }
  return bestBuildable ?? best;
}
