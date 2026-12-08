// Pure functions behind the Spot + perp and Perp + perp scanners.
import type { Asset, Market } from "@/lib/discover-model";
import {
  gradeMarket,
  LIQUIDITY_MIN_OPEN_INTEREST_USD,
  LIQUIDITY_MIN_VOLUME_24H_USD,
  type FailedCheck,
  type Grade,
} from "@/lib/grades";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  fundingFlipped,
  netApr,
  priceDifference,
  spotPerpFeesBps,
  spreadApr,
  spreadPerDayUsd,
} from "@/lib/math";
import type { SpotQuote } from "@/lib/spot-quotes";
import { historyKey, HOLD_DAYS, marketUrl, venueById, PERP_PERP_SIZE_USD, SPOT_PERP_SIZE_USD, type VenueId } from "@/lib/venues";

/** Market data older than this shows "Data delayed". */
export const DATA_DELAYED_AFTER_MS = 5 * 60_000;

export function isDataDelayed(fetchedAtMs: number, nowMs: number): boolean {
  return nowMs - fetchedAtMs > DATA_DELAYED_AFTER_MS;
}

/** In the order the "Hide flagged" chips show them. */
export const FLAGS = ["thinBook", "fundingFlipped", "marketClosed", "borrowFee"] as const;
export type Flag = (typeof FLAGS)[number];

export type ScannerAsset = Pick<Asset, "key" | "kind" | "symbol" | "name" | "image">;
export type ScannerVenue = { id: VenueId; name: string };

export type SpotRow = {
  key: string;
  asset: ScannerAsset;
  venue: ScannerVenue;
  symbol: string;
  marketUrl: string;
  hourlyRate: number;
  apr: number;
  openInterestUsd: number;
  volume24hUsd: number;
  spreadPercent: number | null;
  /** All hedge costs in bps of the amount; null until the asset has a spot quote. */
  feesBps: number | null;
  breakEvenDays: number | null;
  netApr: number | null;
  /** graded, building (under 7 days of history) or no-quote (no spot price yet). */
  status: "graded" | "building" | "no-quote";
  grade: Grade | null;
  failed: FailedCheck[];
  flags: Flag[];
};

const pickAsset = ({ key, kind, symbol, name, image }: ScannerAsset): ScannerAsset => ({ key, kind, symbol, name, image });
const pickVenue = (m: { venue: ScannerVenue }): ScannerVenue => ({ id: m.venue.id, name: m.venue.name });

/**
 * One row per market where shorts are paid, best net APR first (rows without a
 * spot quote last). Fees, break-even and net APR don't depend on the amount:
 * every cost and the funding scale with it.
 */
export function buildSpotRows(input: {
  markets: readonly Market[];
  weeks: Record<string, number[] | null>;
  quotes: Record<string, SpotQuote>;
  now: Date;
  /** Funding rate (% per interval) per history key from the snapshot nearest 24 hours ago. */
  dayAgoRates?: Record<string, number>;
}): SpotRow[] {
  const usOpen = isUsStockMarketOpen(input.now);
  const rows = input.markets
    .filter((m) => m.apr > 0)
    .map((m): SpotRow => {
      const key = historyKey(m.venue.id, m.symbol);
      const equity = m.asset.assetType === "stock" || m.asset.assetType === "etf";
      const dayAgo = input.dayAgoRates?.[key];
      const flags: Flag[] = [];
      if (isThin(m)) flags.push("thinBook");
      // Only the sign matters, so the rate's unit doesn't.
      if (dayAgo !== undefined && fundingFlipped(m.hourlyRate, dayAgo)) flags.push("fundingFlipped");
      if (equity && !usOpen) flags.push("marketClosed");
      if (m.venue.hasBorrowFee) flags.push("borrowFee");
      const quote = input.quotes[m.asset.key];
      const feesBps = quote
        ? spotPerpFeesBps({
            perpTakerFeeBps: m.venue.takerFeeBps,
            perpSpreadPercent: m.spreadPercent ?? 0,
            spotCostBps: quote.costBps,
          })
        : null;
      const feesUsd = feesBps === null ? null : bpsOfUsd(SPOT_PERP_SIZE_USD, feesBps);
      const days = feesUsd === null ? null : breakEvenDays(feesUsd, dailyFundingUsd(SPOT_PERP_SIZE_USD, m.hourlyRate));
      const history = input.weeks[key] ?? null;
      const graded = gradeMarket({
        history,
        openInterestUsd: m.openInterestUsd,
        volume24hUsd: m.volume24hUsd,
        spreadPercent: m.spreadPercent,
        breakEvenDays: days,
        marketClosed: equity ? !usOpen : null,
        hasBorrowFee: m.venue.hasBorrowFee,
      });
      const status = !quote ? "no-quote" : graded.grade === null ? "building" : "graded";

      return {
        key,
        asset: pickAsset(m.asset),
        venue: pickVenue(m),
        symbol: m.symbol,
        marketUrl: marketUrl(m.venue.id, m.symbol),
        hourlyRate: m.hourlyRate,
        apr: m.apr,
        openInterestUsd: m.openInterestUsd,
        volume24hUsd: m.volume24hUsd,
        spreadPercent: m.spreadPercent,
        feesBps,
        breakEvenDays: days,
        netApr:
          feesUsd === null
            ? null
            : netApr({ amountUsd: SPOT_PERP_SIZE_USD, hourlyRate: m.hourlyRate, feesUsd, holdDays: HOLD_DAYS }),
        status,
        grade: status === "graded" ? graded.grade : null,
        failed: quote ? graded.failed : [],
        flags,
      };
    });
  return rows.sort((a, b) => (b.netApr ?? -Infinity) - (a.netApr ?? -Infinity) || b.apr - a.apr);
}

/**
 * The hedge Discover suggests: the best net APR among coins with a spot quote,
 * the liquidity check's minimums and no flags. Rows are already sorted.
 */
export function bestSpotRow(rows: readonly SpotRow[]): SpotRow | null {
  return (
    rows.find(
      (r) =>
        r.status !== "no-quote" &&
        r.netApr !== null &&
        r.netApr > 0 &&
        r.asset.kind === "coin" &&
        r.flags.length === 0 &&
        r.openInterestUsd >= LIQUIDITY_MIN_OPEN_INTEREST_USD &&
        r.volume24hUsd >= LIQUIDITY_MIN_VOLUME_24H_USD
    ) ?? null
  );
}

const RISK_ORDER = { A: 0, B: 1, C: 2 } as const;
const riskRank = (r: SpotRow) => (r.grade !== null ? RISK_ORDER[r.grade] : r.status === "building" ? 3 : 4);

/** The Simple view's "best first": known lower risk first, then net APR; unknown risk last. */
export function bestFirst(rows: readonly SpotRow[]): SpotRow[] {
  return [...rows].sort((a, b) => riskRank(a) - riskRank(b) || (b.netApr ?? -Infinity) - (a.netApr ?? -Infinity));
}

// ---------------------------------------------------------------------------
// Perp + perp

export type PairLeg = {
  venue: ScannerVenue;
  symbol: string;
  marketUrl: string;
  apr: number;
  openInterestUsd: number;
};

export type PairRow = {
  key: string;
  asset: ScannerAsset;
  short: PairLeg;
  long: PairLeg;
  spreadApr: number;
  sizeUsd: number;
  dailyUsd: number;
  /** (short − long) ÷ long price; null when a price is missing. */
  priceDifference: number | null;
  /** thinBook: either leg under the liquidity minimums; borrowFee: either venue charges one. */
  flags: Flag[];
};

/** What pairing needs of a market; small enough to send to the browser, which re-pairs as venues are toggled. */
export type PairMarket = {
  asset: ScannerAsset;
  venue: ScannerVenue;
  symbol: string;
  apr: number;
  openInterestUsd: number;
  volume24hUsd: number;
  priceUsd: number | null;
};

export const toPairMarket = (m: Market): PairMarket => ({
  asset: pickAsset(m.asset),
  venue: pickVenue(m),
  symbol: m.symbol,
  apr: m.apr,
  openInterestUsd: m.openInterestUsd,
  volume24hUsd: m.volume24hUsd,
  priceUsd: m.priceUsd,
});

const isThin = (m: { openInterestUsd: number; volume24hUsd: number }) =>
  m.openInterestUsd < LIQUIDITY_MIN_OPEN_INTEREST_USD || m.volume24hUsd < LIQUIDITY_MIN_VOLUME_24H_USD;

const leg = (m: PairMarket): PairLeg => ({
  venue: pickVenue(m),
  symbol: m.symbol,
  marketUrl: marketUrl(m.venue.id, m.symbol),
  apr: m.apr,
  openInterestUsd: m.openInterestUsd,
});

const hasBorrowFee = (m: PairMarket) => venueById(m.venue.id)?.hasBorrowFee ?? false;

/** Highest-funding short and lowest-funding long on another venue, if that pays. */
function widestPair(group: readonly PairMarket[]): [PairMarket, PairMarket] | null {
  const sorted = [...group].sort((a, b) => b.apr - a.apr);
  const short = sorted[0];
  const long = sorted.findLast((m) => m.venue.id !== short?.venue.id);
  return short && long && spreadApr(short.apr, long.apr) > 0 ? [short, long] : null;
}

/**
 * One pair per coin (within `venueIds` when given): its widest pair between
 * markets with enough liquidity and no borrow fee, or else its widest pair
 * overall, flagged. Pairs that don't pay are left out; widest first.
 */
export function buildPairs(markets: readonly PairMarket[], venueIds?: readonly string[] | null): PairRow[] {
  const byAsset = new Map<string, PairMarket[]>();
  for (const m of markets) {
    if (venueIds && !venueIds.includes(m.venue.id)) continue;
    byAsset.set(m.asset.key, [...(byAsset.get(m.asset.key) ?? []), m]);
  }
  const pairs: PairRow[] = [];
  for (const group of byAsset.values()) {
    const legs = widestPair(group.filter((m) => !isThin(m) && !hasBorrowFee(m))) ?? widestPair(group);
    if (!legs) continue;
    const [short, long] = legs;
    const spread = spreadApr(short.apr, long.apr);
    pairs.push({
      key: `${short.asset.key}|${short.venue.id}|${long.venue.id}`,
      asset: pickAsset(short.asset),
      short: leg(short),
      long: leg(long),
      spreadApr: spread,
      sizeUsd: PERP_PERP_SIZE_USD,
      dailyUsd: spreadPerDayUsd(PERP_PERP_SIZE_USD, spread),
      priceDifference:
        short.priceUsd !== null && long.priceUsd !== null && long.priceUsd > 0
          ? priceDifference(short.priceUsd, long.priceUsd)
          : null,
      flags: [
        ...(isThin(short) || isThin(long) ? (["thinBook"] as const) : []),
        ...(hasBorrowFee(short) || hasBorrowFee(long) ? (["borrowFee"] as const) : []),
      ],
    });
  }
  return pairs.sort((a, b) => b.spreadApr - a.spreadApr);
}

/** The Simple view's "best first": pairs without flags first, each group widest spread first. */
export function pairsBestFirst(pairs: readonly PairRow[]): PairRow[] {
  return [...pairs].sort((a, b) => Number(a.flags.length > 0) - Number(b.flags.length > 0) || b.spreadApr - a.spreadApr);
}

// ---------------------------------------------------------------------------
// Filters

export type MarketType = "crypto" | "tradfi" | "all";

export type RowFilters = {
  query: string;
  marketType: MarketType;
  /** null = every venue. */
  venueIds: readonly string[] | null;
  /** Starred asset keys when "Watchlist only" is on; null when it's off. */
  watchlist: readonly string[] | null;
  hideFlags: readonly Flag[];
};

type Filterable = { asset: ScannerAsset; flags?: readonly Flag[] } & (
  | { venue: ScannerVenue }
  | { short: PairLeg; long: PairLeg }
);

export function filterRows<T extends Filterable>(rows: readonly T[], f: RowFilters): T[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !r.asset.symbol.toLowerCase().includes(q) && !r.asset.name.toLowerCase().includes(q)) return false;
    if (f.marketType === "crypto" && r.asset.kind !== "coin") return false;
    if (f.marketType === "tradfi" && r.asset.kind !== "rwa") return false;
    if (f.venueIds) {
      const venues = "venue" in r ? [r.venue.id] : [r.short.venue.id, r.long.venue.id];
      if (!venues.every((v) => f.venueIds!.includes(v))) return false;
    }
    if (f.watchlist && !f.watchlist.includes(r.asset.key)) return false;
    if (r.flags?.some((flag) => f.hideFlags.includes(flag))) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Tokenized stocks

/** The xStocks token (on Solana) for a real-world asset symbol: NVDA → NVDAx. */
export function xstockCoinId(rwaSymbol: string, xstocks: readonly { id: string; symbol: string }[]): string | null {
  const wanted = `${rwaSymbol.toLowerCase()}x`;
  return xstocks.find((c) => c.symbol.toLowerCase() === wanted)?.id ?? null;
}
