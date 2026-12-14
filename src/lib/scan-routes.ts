// Scan: perp-to-perp funding routes. Every route pairs two perps on the same
// asset (matched on CoinGecko ids, src/lib/asset-match.ts, with contract
// multipliers resolved: routeAssetKey) and always has at least one leg on a
// supported hedge venue (Phoenix, BULK, Pacifica, Backpack); the rule is
// enforced here, where routes are built and selected, not only in the page's
// filters. Long = the leg with the lower hourly funding, short = the higher.
// Pure and client-safe: src/lib/scan-data.ts loads the inputs, the Scan page
// filters and sorts with these functions.
//
// Units: a leg's hourlyRate is its venue's rate per settlement ÷ the market's
// own verified interval (math.ts hourlyRateFromPercent); a route's spread8h is
// (short − long) × 8 and its grossApr is spread8h × 1,095 (= hourly × 8,760,
// math.ts fundingAprFromHourlyRate), gross funding on one leg's notional.
// Funding is a share of notional, so a contract multiplier (1000BONK, kPEPE)
// never changes a rate; it only changes the price of one contract.
import type { Benchmark } from "@/lib/benchmark";
import { EXAMPLE_HOLD_DAYS, freshnessOf, riskRank, type Freshness } from "@/lib/earn-view";
import { gradeMarket, LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD, type FailedCheck, type Grade } from "@/lib/grades";
import { MAX_BASIS_DAYS } from "@/lib/hedge-checks";
import { HISTORY_HOURS, HISTORY_MIN_HOURS } from "@/lib/history";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  basisFundingDays,
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  formatCompactUsd,
  formatDecimalDays,
  formatInteger,
  formatPercent,
  fundingAprFromHourlyRate,
  fundingFlipped,
  fundingOverDaysUsd,
  holdNetUsd,
  priceDifference,
  standardDeviation,
} from "@/lib/math";
import type { OtherVenueMarket, OtherVenues, VenueStatus } from "@/lib/other-venues";
import type { Asset, Market } from "@/lib/overview-model";
import { gradeSummary, type ScannerAsset } from "@/lib/scanner-model";
import { historyKey, KILO, VENUES, venueById } from "@/lib/venues";

// ---------------------------------------------------------------------------
// Venues

/** The four venues a route must touch at least once. */
export const SUPPORTED_VENUE_IDS = ["phoenix", "bulk", "pacifica", "backpack-futures"] as const;
export type SupportedVenueId = (typeof SUPPORTED_VENUE_IDS)[number];

export type ExchangeKind = "dex" | "cex";
export type RouteType = "dex-dex" | "dex-cex" | "cex-cex";

/** Where a venue's funding rate comes from. */
export type RateSource = "coingecko" | "venue";

export type ScanVenue = {
  id: string;
  name: string;
  kind: ExchangeKind;
  supported: boolean;
  /** CoinGecko's exchange logo; null when CoinGecko has none. */
  logo: string | null;
  /** Current funding source: the venue's own API (supported venues, when it answered) or CoinGecko. */
  source: RateSource;
  /** When this venue's rates were last read successfully (ms); null when it has no data now. */
  fetchedAt: number | null;
  /** How often the source refreshes (ms), for freshnessOf. */
  expectedMs: number;
  /** Markets that can be a route leg right now. */
  markets: number;
  /** Why the venue's rates aren't usable, in plain words; null when they are. */
  unavailable: string | null;
};

// ---------------------------------------------------------------------------
// Markets and legs

export type ScanCategory = "crypto" | "stocks" | "commodities";

export type ScanLeg = {
  venueId: string;
  /** The venue's market symbol as CoinGecko reports it (e.g. 1000BONKUSDT, kBONK-USD). */
  symbol: string;
  /** Funding as a fraction per hour, from the market's own settlement interval; positive = longs pay shorts. */
  hourlyRate: number;
  /** Funding as a fraction per settlement interval, as the venue reports it. */
  ratePerInterval: number;
  intervalHours: number;
  source: RateSource;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  /** Price of one unit of the underlying (contract multiplier removed); null when unknown. */
  priceUsd: number | null;
  /** Underlying units per quoted contract unit: 1000 for 1000BONK, kBONK and kPEPE; 1 otherwise. */
  multiplier: number;
  /** Bid-ask spread in percent, when reported. */
  spreadPercent: number | null;
  /** Base taker fee in bps; null when FundFlow can't verify it. */
  takerFeeBps: number | null;
  /** The venue rounds its hourly rates (no finer than ±0.44% APR). */
  lowPrecision: boolean;
  /** The exact perp market's trade page. */
  tradeUrl: string;
  /** Hourly funding a day ago, when stored. */
  dayAgoHourlyRate: number | null;
  /** Hours of stored hourly history for this leg (0–168). */
  historyHours: number;
};

export type ScanMarket = {
  /** Asset key, "coin:<id>" or "rwa:<id>". */
  key: string;
  asset: ScannerAsset;
  category: ScanCategory;
  /** A stock or ETF while the US market is closed. */
  marketClosed: boolean;
  /** CoinGecko market median across ranked non-Solana venues; null under the venue minimum. */
  median: Benchmark | null;
  /** One leg per venue (its deepest market on the asset), every tracked venue. */
  legs: ScanLeg[];
  /** Every route with at least one supported leg, all legs (selection is applied by selectRoutes). */
  routes: Route[];
};

// ---------------------------------------------------------------------------
// Routes

export type RouteWarning = "marketClosed" | "fundingFlipped" | "lowLiquidity" | "staleData" | "limitedHistory";

export type Route = {
  /** `${marketKey}|${longVenueId}>${shortVenueId}` */
  key: string;
  marketKey: string;
  /** Index into the market's legs. */
  long: number;
  short: number;
  type: RouteType;
  /** short − long, both normalised to 8 hours, as a fraction (0.0001 = 0.01% per 8h). */
  spread8h: number;
  /** spread8h × 1,095: gross annualised funding on one leg's notional, before fees. */
  grossApr: number;
  /** Meets "Hedgeable only": both legs tradeable with data, verified intervals, liquidity and execution requirements. */
  hedgeable: boolean;
  /** Why it isn't hedgeable, plain words; empty when it is. */
  notHedgeable: string[];
  grade: Grade | null;
  status: "graded" | "building";
  failed: FailedCheck[];
  /** The grade in plain words, e.g. "B: spread positive 150 of 168 hours, OI $2.1M on the thinner leg". */
  summary: string;
  warnings: RouteWarning[];
  /** Hours (of the aligned history) the spread favoured this direction, and how many hours were aligned; null without history. */
  persistence: { positiveHours: number; hours: number } | null;
  /** Standard deviation of the hourly spread over the aligned history, as an APR fraction; null without history. */
  volatilityApr: number | null;
  /** (short price − long price) ÷ long price, multipliers removed; null without both prices. */
  basis: number | null;
  /** Both legs' taker fees to open and close (4 trades), bps; null when either fee is unverified. */
  feesBps: number | null;
  /** A 7-day example on $1,000 per leg at today's spread, only with a verified fee and enough history; null otherwise. */
  example7d: { fundingUsd: number; feesUsd: number; netUsd: number } | null;
};

// ---------------------------------------------------------------------------
// Selection, filters, sorting (state the page keeps; functions in this file apply it)

export type VenueSelection = {
  /** Selected supported venues (subset of SUPPORTED_VENUE_IDS). */
  supported: readonly string[];
  /** Selected comparison venues (the tracked venues that aren't supported). */
  comparison: readonly string[];
};

export type RouteTypeFilter = RouteType | "all";
export type CategoryFilter = ScanCategory | "all";

export type ScanFilters = {
  query: string;
  category: CategoryFilter;
  routeType: RouteTypeFilter;
  hedgeableOnly: boolean;
  /** Minimum gross funding spread APR (fraction, per leg, before fees) a route needs to be listed. */
  minApr: number;
  /** List routes above SCAN_OUTLIER_APR too (hidden by default: such rates are rarely real for long). */
  showOutliers: boolean;
};

export type ScanSortKey = "spread" | "aprDesc" | "aprAsc" | "risk" | "liquidity" | "openInterest" | "volume" | "asset";

/** GET /api/scan's body (src/lib/scan-data.ts getScanData). */
export type ScanData = {
  fetchedAt: number;
  venues: ScanVenue[];
  markets: ScanMarket[];
  /** Newest stored funding hour behind the routes' history (ms); null before any. */
  historyAt: number | null;
};

export type { Freshness };

// ---------------------------------------------------------------------------
// Venues and units

const DEX_SUPPORTED: readonly string[] = ["phoenix", "bulk", "pacifica"];

/** Phoenix, BULK and Pacifica are DEXs and Backpack a CEX; every other venue by its type in src/lib/venues.ts. */
export function exchangeKindOf(venueId: string): ExchangeKind {
  if (DEX_SUPPORTED.includes(venueId)) return "dex";
  if (venueId === "backpack-futures") return "cex";
  return venueById(venueId)?.type === "cex" ? "cex" : "dex";
}

export function isSupportedVenue(venueId: string): boolean {
  return (SUPPORTED_VENUE_IDS as readonly string[]).includes(venueId);
}

export function routeTypeOf(a: ExchangeKind, b: ExchangeKind): RouteType {
  if (a === "dex" && b === "dex") return "dex-dex";
  if (a === "cex" && b === "cex") return "cex-cex";
  return "dex-cex";
}

/** A fraction per hour as a fraction per 8 hours: the unit Scan shows rates and spreads in. */
export function per8hRate(hourlyRate: number): number {
  return hourlyRate * 8;
}

// ---------------------------------------------------------------------------
// Contracts

/**
 * Coins CoinGecko lists for a contract of 1,000 units, mapped to the coin they
 * stand for. Checked 11 Dec 2026: CoinGecko gives Binance, Bybit and Lighter's
 * 1000BONK and Phoenix's KBONK coin_id "1000bonk" (price 0.00187, 1,000 × bonk's
 * 0.00000187) while Backpack's KBONK, MEXC's 1000BONK_USDT and OKX's BONK get
 * "bonk"; Binance and Lighter's 1000SHIB get "1000shib" (no price of its own)
 * while Phoenix, Backpack and Hyperliquid's KSHIB get "shiba-inu".
 * 1000SATS ("1000sats-ordinals") is the coin's own name, not a multiple.
 */
export const MULTIPLE_COINS: Readonly<Record<string, { coinId: string; multiplier: number }>> = {
  "1000bonk": { coinId: "bonk", multiplier: 1000 },
  "1000shib": { coinId: "shiba-inu", multiplier: 1000 },
};

const NUMERIC_MULTIPLE = /^(1000000|100000|10000|1000|1M)(?=[A-Z])/;

/**
 * Underlying units in one quoted contract, from the venue's symbol: 1000 for
 * 1000BONKUSDT, kPEPE-USD and KBONK_USDC_PERP (CoinGecko upper-cases kilo
 * tokens), 1,000,000 for 1000000MOGUSDT and 1MBABYDOGEUSDT, 10,000 for
 * 10000SATSUSDT; 1 otherwise. Kraken's PF_ prefix is skipped.
 */
export function contractMultiplier(symbol: string): number {
  const s = symbol.replace(/^PF_/, "");
  const numeric = NUMERIC_MULTIPLE.exec(s);
  if (numeric) return numeric[1] === "1M" ? 1_000_000 : Number(numeric[1]);
  return KILO.test(s.replace(/^k/, "K")) ? 1000 : 1;
}

/**
 * The asset a market trades for routes: its CoinGecko asset key, with a
 * multiple coin ("coin:1000bonk") resolved to its coin ("coin:bonk") when the
 * symbol confirms the contract holds that multiple; null when it doesn't (the
 * contract size can't be confirmed, so the market is never a leg).
 */
export function routeAssetKey(assetKey: string, symbol: string): string | null {
  const multiple = assetKey.startsWith("coin:") ? MULTIPLE_COINS[assetKey.slice("coin:".length)] : undefined;
  if (!multiple) return assetKey;
  return contractMultiplier(symbol) === multiple.multiplier ? `coin:${multiple.coinId}` : null;
}

const QUOTE = /(USDT|USDC|USDE|USDG|USD1|USD)(?:[-_]?(?:PERP|SWAP))?$/;

/** The currency a market is quoted in, from its symbol (BTCUSDT → USDT, BTC_USDC_PERP → USDC, BTC-USD → USD); null when the symbol doesn't say. */
export function quoteCurrency(symbol: string): string | null {
  return QUOTE.exec(symbol.toUpperCase())?.[1] ?? null;
}

/**
 * CoinGecko rounds `price` to 2 decimals, so a contract price is only
 * precise to 0.05% at $10 or more; a basis is worked out only above it.
 */
export const BASIS_MIN_CONTRACT_PRICE_USD = 10;
/** Two legs this far apart in price aren't the same contract (a multiplier CoinGecko's ids hide); no route is built. */
export const CONTRACT_MISMATCH_BASIS = 0.25;

/** One underlying unit's price from a contract's; null without a price. */
export function unitPriceUsd(contractPriceUsd: number | null, multiplier: number): number | null {
  return contractPriceUsd !== null && contractPriceUsd > 0 ? contractPriceUsd / multiplier : null;
}

function preciseContractPrice(leg: ScanLeg): boolean {
  return leg.priceUsd !== null && leg.priceUsd * leg.multiplier >= BASIS_MIN_CONTRACT_PRICE_USD;
}

// ---------------------------------------------------------------------------
// Legs

/** Each leg's dollar figures: $1,000 per leg for the fees, break-even and 7-day example. */
export const ROUTE_SIZE_USD = 1_000;
/** Own APIs and the Solana venues' CoinGecko fallback refresh every 30 s; other venues' CoinGecko rates every 10 minutes. */
export const SOLANA_EXPECTED_MS = 30_000;
export const OTHER_EXPECTED_MS = 10 * 60_000;

const HOUR_SLOTS_DAY = 24;

/** The slot a day before the newest of 168 hourly slots, or the nearest one beside it. */
function dayAgoFrom(week: readonly (number | null)[] | undefined): number | null {
  if (!week) return null;
  const at = week.length - 1 - HOUR_SLOTS_DAY;
  for (const i of [at, at - 1, at + 1]) if (week[i] !== null && week[i] !== undefined) return week[i];
  return null;
}

/** A leg before its trade page and history are added, with the asset it trades for routes. */
type LegDraft = { routeAsset: string; leg: Omit<ScanLeg, "dayAgoHourlyRate" | "historyHours" | "tradeUrl"> };

function solanaLeg(m: Market, rated: ReadonlySet<string>): LegDraft | null {
  const routeAsset = routeAssetKey(m.asset.key, m.symbol);
  if (!routeAsset) return null;
  const multiplier = contractMultiplier(m.symbol);
  const leg = {
    venueId: m.venue.id,
    symbol: m.symbol,
    hourlyRate: m.hourlyRate,
    ratePerInterval: m.hourlyRate * m.intervalHours,
    intervalHours: m.intervalHours,
    source: rated.has(historyKey(m.venue.id, m.symbol)) ? "venue" : "coingecko",
    openInterestUsd: m.openInterestUsd,
    volume24hUsd: m.volume24hUsd,
    priceUsd: unitPriceUsd(m.priceUsd, multiplier),
    multiplier,
    spreadPercent: m.spreadPercent,
    takerFeeBps: m.venue.takerFeeBps,
    lowPrecision: false,
  } as const;
  return { routeAsset, leg };
}

/**
 * A CoinGecko rate of exactly 0 is no reading (venues that don't publish
 * funding report 0; src/lib/benchmark.ts), so such markets are never legs.
 */
function otherLeg(m: OtherVenueMarket): LegDraft | null {
  if (!m.routeAsset || m.ratePerInterval === 0) return null;
  const multiplier = contractMultiplier(m.symbol);
  const leg = {
    venueId: m.venue,
    symbol: m.symbol,
    hourlyRate: m.hourlyRate,
    ratePerInterval: m.ratePerInterval,
    intervalHours: m.intervalHours,
    source: "coingecko",
    openInterestUsd: m.openInterestUsd,
    volume24hUsd: m.volume24hUsd,
    priceUsd: unitPriceUsd(m.priceUsd, multiplier),
    multiplier,
    spreadPercent: m.spreadPercent,
    takerFeeBps: m.takerFeeBps,
    lowPrecision: m.lowPrecision,
  } as const;
  return { routeAsset: m.routeAsset, leg };
}

/** Crypto for coins; commodities for CoinGecko's commodity RWAs; stocks for the other RWAs (stocks, ETFs). */
export function scanCategory(asset: Pick<Asset, "kind" | "assetType">): ScanCategory {
  if (asset.kind === "coin") return "crypto";
  return asset.assetType === "commodity" ? "commodities" : "stocks";
}

// ---------------------------------------------------------------------------
// Routes

/** What buildRoutes needs to know about each leg's venue. */
export type LegVenue = { name: string; status: VenueStatus; stale: boolean };

const STATUS_REASON: Record<Exclude<VenueStatus, "ranked">, string> = {
  noData: "has no funding data right now",
  intervalUnverified: "has no verified funding interval yet",
  lowPrecision: "rounds its hourly funding rates (no finer than ±0.44% APR)",
};

/** Why a route isn't hedgeable, in plain words; empty when it is. */
function notHedgeableReasons(legs: readonly ScanLeg[], venues: Record<string, LegVenue>): string[] {
  const reasons: string[] = [];
  for (const leg of legs) {
    const v = venues[leg.venueId];
    if (v.status !== "ranked") reasons.push(`${v.name} ${STATUS_REASON[v.status]}.`);
    else if (leg.lowPrecision) reasons.push(`${v.name} ${STATUS_REASON.lowPrecision}.`);
    if (v.stale) reasons.push(`${v.name}'s funding data is stale.`);
    if (!leg.tradeUrl) reasons.push(`${v.name} has no trade page for ${leg.symbol}.`);
    const oi = leg.openInterestUsd ?? 0;
    const volume = leg.volume24hUsd ?? 0;
    if (oi < LIQUIDITY_MIN_OPEN_INTEREST_USD) {
      reasons.push(`Open interest ${formatCompactUsd(oi)} on ${v.name} (needs ${formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)}).`);
    }
    if (volume < LIQUIDITY_MIN_VOLUME_24H_USD) {
      reasons.push(`24h volume ${formatCompactUsd(volume)} on ${v.name} (needs ${formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)}).`);
    }
  }
  return reasons;
}

/** Both legs' taker fees to open and close (2 trades a leg), in bps of one leg's notional; null when either is unverified. */
export function routeFeesBps(long: Pick<ScanLeg, "takerFeeBps">, short: Pick<ScanLeg, "takerFeeBps">): number | null {
  if (long.takerFeeBps === null || short.takerFeeBps === null) return null;
  return 2 * long.takerFeeBps + 2 * short.takerFeeBps;
}

/** Hourly spread (short − long) in the hours both legs have, oldest first. */
export function alignedSpread(longWeek: readonly (number | null)[] | undefined, shortWeek: readonly (number | null)[] | undefined): number[] {
  if (!longWeek || !shortWeek) return [];
  const out: number[] = [];
  const n = Math.min(longWeek.length, shortWeek.length);
  for (let i = 0; i < n; i++) {
    const l = longWeek[longWeek.length - n + i];
    const s = shortWeek[shortWeek.length - n + i];
    if (l !== null && s !== null) out.push(s - l);
  }
  return out;
}

const thinner = (a: number | null, b: number | null) => Math.min(a ?? 0, b ?? 0);

function wider(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/**
 * Every route on one market: each pair of legs with at least one supported
 * venue (pairs without one are never built), long on the lower hourly rate.
 * Equal rates still make a route, with a spread of 0. Pairs whose prices are
 * CONTRACT_MISMATCH_BASIS or more apart aren't the same contract and are left out.
 */
export function buildRoutes(input: {
  marketKey: string;
  legs: readonly ScanLeg[];
  venues: Record<string, LegVenue>;
  /** True or false for stocks and ETFs (US market closed); null where market hours don't apply. */
  marketClosed: boolean | null;
  /** Each market's 168 hourly rates ending this hour (null = missing), keyed by historyKey(venue, symbol). */
  weeks: Record<string, readonly (number | null)[]>;
}): Route[] {
  const { legs } = input;
  const routes: Route[] = [];
  for (let i = 0; i < legs.length; i++) {
    for (let j = i + 1; j < legs.length; j++) {
      if (!isSupportedVenue(legs[i].venueId) && !isSupportedVenue(legs[j].venueId)) continue;
      const [long, short] = legs[j].hourlyRate < legs[i].hourlyRate ? [j, i] : [i, j];
      const route = buildRoute(input, long, short);
      if (route) routes.push(route);
    }
  }
  return routes;
}

function buildRoute(
  input: { marketKey: string; legs: readonly ScanLeg[]; venues: Record<string, LegVenue>; marketClosed: boolean | null; weeks: Record<string, readonly (number | null)[]> },
  longIndex: number,
  shortIndex: number
): Route | null {
  const long = input.legs[longIndex];
  const short = input.legs[shortIndex];
  const longVenue = input.venues[long.venueId];
  const shortVenue = input.venues[short.venueId];

  const hasBasis = preciseContractPrice(long) && preciseContractPrice(short);
  const basis = hasBasis ? priceDifference(short.priceUsd!, long.priceUsd!) : null;
  if (basis !== null && Math.abs(basis) >= CONTRACT_MISMATCH_BASIS) return null;

  const spreadHourly = short.hourlyRate - long.hourlyRate;

  const history = alignedSpread(input.weeks[historyKey(long.venueId, long.symbol)], input.weeks[historyKey(short.venueId, short.symbol)]);
  const enoughHistory = history.length >= HISTORY_MIN_HOURS;
  const positiveHours = history.filter((s) => s > 0).length;

  const feesBps = routeFeesBps(long, short);
  const feesUsd = feesBps === null ? null : bpsOfUsd(ROUTE_SIZE_USD, feesBps);
  const flippedLegs = [long, short].filter((l) => l.dayAgoHourlyRate !== null && fundingFlipped(l.hourlyRate, l.dayAgoHourlyRate));
  const spreadDayAgo = long.dayAgoHourlyRate !== null && short.dayAgoHourlyRate !== null ? short.dayAgoHourlyRate - long.dayAgoHourlyRate : null;
  const spreadFlipped = spreadDayAgo !== null && fundingFlipped(spreadHourly, spreadDayAgo);
  const staleVenues = [longVenue, shortVenue].filter((v) => v.stale);
  const lowLiquidity = [long, short].some(
    (l) => (l.openInterestUsd ?? 0) < LIQUIDITY_MIN_OPEN_INTEREST_USD || (l.volume24hUsd ?? 0) < LIQUIDITY_MIN_VOLUME_24H_USD
  );

  const extra: FailedCheck[] = [];
  const basisDays = basis === null ? null : basisFundingDays(basis, spreadHourly);
  if (basis !== null && basis < 0 && (basisDays === null || basisDays > MAX_BASIS_DAYS)) {
    const pct = formatPercent(basis, { signed: true, decimals: 2 });
    extra.push({
      check: "basis",
      reason: `Price basis ${basisDays === null ? pct : `${pct} ≈ ${formatDecimalDays(basisDays)} of the spread`}: the short starts below the long (limit ${formatDecimalDays(MAX_BASIS_DAYS)}).`,
    });
  }
  if (flippedLegs.length || spreadFlipped) {
    const names = flippedLegs.map((l) => input.venues[l.venueId].name);
    extra.push({
      check: "flipped",
      reason: names.length
        ? `Funding changed direction on ${names.join(" and ")} in the last day.`
        : "The spread ran the other way a day ago.",
    });
  }
  if (staleVenues.length) {
    extra.push({ check: "stale", reason: `${staleVenues.map((v) => v.name).join(" and ")} funding data is stale.` });
  }

  const graded = gradeMarket({
    subject: "route",
    history: enoughHistory ? history : null,
    openInterestUsd: thinner(long.openInterestUsd, short.openInterestUsd),
    volume24hUsd: thinner(long.volume24hUsd, short.volume24hUsd),
    spreadPercent: wider(long.spreadPercent, short.spreadPercent),
    breakEvenDays: breakEvenDays(feesUsd ?? 0, dailyFundingUsd(ROUTE_SIZE_USD, spreadHourly)),
    marketClosed: input.marketClosed,
    coingeckoFailed: extra,
  });
  // Without a verified fee there is no break-even to judge: say so instead of the generic reason.
  const failed =
    feesBps === null
      ? graded.failed.map((f) => (f.check === "breakEven" ? { check: f.check, reason: "Trading fees aren't verified on both legs." } : f))
      : graded.failed;

  const warnings: RouteWarning[] = [];
  if (input.marketClosed) warnings.push("marketClosed");
  if (flippedLegs.length || spreadFlipped) warnings.push("fundingFlipped");
  if (lowLiquidity) warnings.push("lowLiquidity");
  if (staleVenues.length) warnings.push("staleData");
  if (!enoughHistory) warnings.push("limitedHistory");

  const notHedgeable = notHedgeableReasons([long, short], input.venues);
  const persistence = history.length ? { positiveHours, hours: history.length } : null;
  return {
    ...derivedFigures(input.marketKey, input.legs, longIndex, shortIndex, enoughHistory),
    hedgeable: notHedgeable.length === 0,
    notHedgeable,
    grade: graded.grade,
    status: graded.grade === null ? "building" : "graded",
    failed,
    summary: routeSummary({ grade: graded.grade, persistence, basis }, long, short, longVenue.name, shortVenue.name),
    warnings,
    persistence,
    volatilityApr: standardDeviation(history.map(fundingAprFromHourlyRate)),
    basis,
  };
}

/**
 * A route's figures that follow from its two legs alone: its key, type,
 * spread, Gross APR, fees and (with enough history) the 7-day example.
 * decodeScanData rebuilds them the same way instead of sending them.
 */
function derivedFigures(
  marketKey: string,
  legs: readonly ScanLeg[],
  longIndex: number,
  shortIndex: number,
  enoughHistory: boolean
): Pick<Route, "key" | "marketKey" | "long" | "short" | "type" | "spread8h" | "grossApr" | "feesBps" | "example7d"> {
  const long = legs[longIndex];
  const short = legs[shortIndex];
  const spreadHourly = short.hourlyRate - long.hourlyRate;
  const feesBps = routeFeesBps(long, short);
  const feesUsd = feesBps === null ? null : bpsOfUsd(ROUTE_SIZE_USD, feesBps);
  const fundingUsd = fundingOverDaysUsd(ROUTE_SIZE_USD, spreadHourly, EXAMPLE_HOLD_DAYS);
  return {
    key: `${marketKey}|${long.venueId}>${short.venueId}`,
    marketKey,
    long: longIndex,
    short: shortIndex,
    type: routeTypeOf(exchangeKindOf(long.venueId), exchangeKindOf(short.venueId)),
    spread8h: per8hRate(short.hourlyRate) - per8hRate(long.hourlyRate),
    grossApr: fundingAprFromHourlyRate(spreadHourly),
    feesBps,
    example7d: feesUsd !== null && enoughHistory ? { fundingUsd, feesUsd, netUsd: holdNetUsd({ fundingUsd, stakingUsd: 0, feesUsd }) } : null,
  };
}

/**
 * toLocaleString takes tens of microseconds a call and decodeScanData writes
 * some 5,000 summaries from far fewer distinct figures, so their text is kept
 * here (cleared once it holds FORMATTED_MAX entries).
 */
const FORMATTED_MAX = 10_000;
const formattedCache = new Map<string, string>();

function formatted(kind: "usd" | "integer", value: number): string {
  const key = `${kind}${value}`;
  let text = formattedCache.get(key);
  if (text === undefined) {
    if (formattedCache.size >= FORMATTED_MAX) formattedCache.clear();
    text = kind === "usd" ? formatCompactUsd(value) : formatInteger(value);
    formattedCache.set(key, text);
  }
  return text;
}

/** "B: spread favoured this direction 150 of 168 hours, open interest $2.1M on the thinner leg, price basis +0.12%". */
function routeSummary(
  route: Pick<Route, "grade" | "persistence" | "basis">,
  long: ScanLeg,
  short: ScanLeg,
  longName: string,
  shortName: string
): string {
  const hours = route.persistence?.hours ?? 0;
  const facts = [
    hours >= HISTORY_MIN_HOURS
      ? `spread favoured this direction ${formatted("integer", route.persistence?.positiveHours ?? 0)} of ${formatted("integer", hours)} hours`
      : `${formatted("integer", hours)} of ${formatted("integer", HISTORY_HOURS)} hours of spread history`,
    `open interest ${formatted("usd", thinner(long.openInterestUsd, short.openInterestUsd))} on the thinner leg`,
  ];
  if (route.basis !== null) {
    const quotes = [quoteCurrency(long.symbol), quoteCurrency(short.symbol)];
    const mixed = quotes[0] !== null && quotes[1] !== null && quotes[0] !== quotes[1];
    facts.push(
      `price basis ${formatPercent(route.basis, { signed: true, decimals: 2 })}${mixed ? ` (prices in ${quotes[0]} on ${longName} and ${quotes[1]} on ${shortName}, so it includes their exchange rate)` : ""}`
    );
  }
  return gradeSummary(route.grade, facts);
}

// ---------------------------------------------------------------------------
// Scan data (server side: src/lib/scan-data.ts loads the inputs)

const STATUS_UNAVAILABLE: Record<Exclude<VenueStatus, "ranked">, string> = {
  noData: "No perps with a funding rate right now.",
  intervalUnverified: "Its funding intervals aren't verified yet, so its rates can't be converted to 8 hours.",
  lowPrecision: "It rounds its hourly funding rates (no finer than ±0.44% APR), so its routes aren't hedgeable.",
};

/** Stale when it has no data or its last read is older than freshnessOf's delayed window. */
export function isStale(fetchedAt: number | null, expectedMs: number, nowMs: number): boolean {
  return fetchedAt === null || freshnessOf(nowMs - fetchedAt, expectedMs) === "stale";
}

/**
 * Every venue and every market a supported venue lists, with one leg per
 * venue (its deepest market by open interest) and every route.
 */
export function buildScanData(input: {
  /** The Solana venues' markets (src/lib/market-data.ts getMarketData). */
  solana: {
    markets: readonly Market[];
    /** When CoinGecko's Solana tickers were read (ms). */
    fetchedAt: number;
    /** When each Solana venue's own funding API last answered (ms). */
    venueFetchedAt: Partial<Record<string, number>>;
    /** historyKey of the markets whose rate came from the venue's own API. */
    venueRated: readonly string[];
  };
  /** Other venues' markets and statuses (src/lib/other-venues.ts), and when CoinGecko's tickers were read (ms); null when they couldn't be. */
  other: OtherVenues & { fetchedAt: number | null };
  logos: Record<string, string>;
  medians: Record<string, Benchmark>;
  /** 168 hourly rates per market ending this hour, null for missing hours, keyed by historyKey. */
  weeks: Record<string, readonly (number | null)[]>;
  now: Date;
}): { venues: ScanVenue[]; markets: ScanMarket[] } {
  const nowMs = input.now.getTime();
  const usOpen = isUsStockMarketOpen(input.now);
  const rated = new Set(input.solana.venueRated);
  const otherStatus = new Map(input.other.venues.map((v) => [v.id, v.status]));

  // Assets: every one a Solana venue lists, keyed for routes; the coin's own entry wins over a multiple's.
  const assets = new Map<string, Asset>();
  const drafts: LegDraft[] = [];
  for (const m of input.solana.markets) {
    const draft = solanaLeg(m, rated);
    if (!draft) continue;
    drafts.push(draft);
    const current = assets.get(draft.routeAsset);
    if (!current || (current.key !== draft.routeAsset && m.asset.key === draft.routeAsset)) assets.set(draft.routeAsset, m.asset);
  }
  for (const m of input.other.markets) {
    const draft = otherLeg(m);
    if (draft && assets.has(draft.routeAsset)) drafts.push(draft);
  }

  // Deepest market per venue per asset.
  const deepest = new Map<string, Map<string, LegDraft["leg"]>>();
  for (const { routeAsset, leg } of drafts) {
    const byVenue = deepest.get(routeAsset) ?? new Map<string, LegDraft["leg"]>();
    const current = byVenue.get(leg.venueId);
    if (!current || (leg.openInterestUsd ?? 0) > (current.openInterestUsd ?? 0)) byVenue.set(leg.venueId, leg);
    deepest.set(routeAsset, byVenue);
  }

  // Venues.
  const solanaHasData = new Set(input.solana.markets.map((m) => m.venue.id));
  const legVenues: Record<string, LegVenue> = {};
  const venues: ScanVenue[] = VENUES.map((v) => {
    const supported = isSupportedVenue(v.id);
    const own = input.solana.venueFetchedAt[v.id];
    const status: VenueStatus = supported ? (solanaHasData.has(v.id) ? "ranked" : "noData") : (otherStatus.get(v.id) ?? "noData");
    const fetchedAt = supported
      ? (own ?? (solanaHasData.has(v.id) ? input.solana.fetchedAt : null))
      : status === "noData"
        ? null
        : input.other.fetchedAt;
    const expectedMs = supported ? SOLANA_EXPECTED_MS : OTHER_EXPECTED_MS;
    legVenues[v.id] = { name: v.name, status, stale: isStale(fetchedAt, expectedMs, nowMs) };
    return {
      id: v.id,
      name: v.name,
      kind: exchangeKindOf(v.id),
      supported,
      logo: input.logos[v.id] ?? null,
      source: supported && own !== undefined ? "venue" : "coingecko",
      fetchedAt,
      expectedMs,
      markets: 0,
      unavailable: status === "ranked" ? null : STATUS_UNAVAILABLE[status],
    };
  });
  const markets: ScanMarket[] = [];
  const legCount = new Map<string, number>();
  for (const [key, asset] of assets) {
    const byVenue = deepest.get(key);
    if (!byVenue) continue;
    const legs: ScanLeg[] = [];
    const venuesForLegs: Record<string, LegVenue> = {};
    for (const leg of byVenue.values()) {
      const venue = venueById(leg.venueId);
      if (!venue) continue;
      const week = input.weeks[historyKey(leg.venueId, leg.symbol)];
      legs.push({ ...leg, tradeUrl: venue.tradeUrl(leg.symbol), dayAgoHourlyRate: dayAgoFrom(week), historyHours: week ? week.filter((r) => r !== null).length : 0 });
      // A Solana leg read from CoinGecko is as old as CoinGecko's Solana tickers, not the venue's own API.
      const stale =
        isSupportedVenue(leg.venueId) && leg.source === "coingecko"
          ? isStale(input.solana.fetchedAt, SOLANA_EXPECTED_MS, nowMs)
          : legVenues[leg.venueId].stale;
      venuesForLegs[leg.venueId] = { ...legVenues[leg.venueId], stale };
    }
    // Supported venues first, then deepest first.
    legs.sort((a, b) => Number(isSupportedVenue(b.venueId)) - Number(isSupportedVenue(a.venueId)) || (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0));
    if (!legs.some((l) => isSupportedVenue(l.venueId))) continue;
    for (const l of legs) legCount.set(l.venueId, (legCount.get(l.venueId) ?? 0) + 1);
    const marketClosed = asset.assetType === "stock" || asset.assetType === "etf" ? !usOpen : null;
    markets.push({
      key,
      asset: { key, kind: asset.kind, symbol: asset.symbol, name: asset.name, image: asset.image } satisfies ScannerAsset,
      category: scanCategory(asset),
      marketClosed: marketClosed === true,
      median: input.medians[key] ?? null,
      legs,
      routes: buildRoutes({ marketKey: key, legs, venues: venuesForLegs, marketClosed, weeks: input.weeks }),
    });
  }
  return { venues: venues.map((v) => ({ ...v, markets: legCount.get(v.id) ?? 0 })), markets };
}

// ---------------------------------------------------------------------------
// Selection, filters and sorting (client side)

/** Perp to perp's default minimum Gross APR: 15% per leg, before fees. */
export const SCAN_MIN_GROSS_APR = 0.15;

/** Gross APR above which a route is an outlier: 100% per leg, before fees. */
export const SCAN_OUTLIER_APR = 1;

/** A route whose Gross APR is above SCAN_OUTLIER_APR: hidden unless "Show outliers" is on, and marked "Unusual rate, check the venue". */
export const isOutlierRoute = (r: Pick<Route, "grossApr">): boolean => r.grossApr > SCAN_OUTLIER_APR;

export const DEFAULT_SCAN_FILTERS: ScanFilters = {
  query: "",
  category: "all",
  routeType: "all",
  hedgeableOnly: true,
  minApr: SCAN_MIN_GROSS_APR,
  showOutliers: false,
};
export const DEFAULT_SCAN_SORT: ScanSortKey = "spread";

/** Every venue selected: the supported ones and every comparison venue. */
export function defaultSelection(venues: readonly ScanVenue[]): VenueSelection {
  return {
    supported: venues.filter((v) => isSupportedVenue(v.id)).map((v) => v.id),
    comparison: venues.filter((v) => !isSupportedVenue(v.id)).map((v) => v.id),
  };
}

/**
 * Routes of one market allowed by the selection: each leg is a selected
 * supported or selected comparison venue, and at least one leg is a selected
 * supported venue (enforced here too).
 */
export function selectRoutes(market: ScanMarket, selection: VenueSelection): Route[] {
  const supported = new Set(selection.supported);
  const comparison = new Set(selection.comparison);
  const allowed = (id: string) => (isSupportedVenue(id) ? supported.has(id) : comparison.has(id));
  return market.routes.filter((r) => {
    const a = market.legs[r.long].venueId;
    const b = market.legs[r.short].venueId;
    return allowed(a) && allowed(b) && (isSupportedVenue(a) || isSupportedVenue(b));
  });
}

export type ScanRowView = { market: ScanMarket; routes: Route[]; best: Route };

type Ranked = { market: ScanMarket; route: Route };

/** The thinner leg's figure (missing counts as 0). */
function thinnerLeg(x: Ranked, figure: (l: ScanLeg) => number | null): number {
  return Math.min(figure(x.market.legs[x.route.long]) ?? 0, figure(x.market.legs[x.route.short]) ?? 0);
}

/** "liquidity": the thinner leg's smaller of open interest and 24h volume. */
export function routeLiquidityUsd(market: ScanMarket, route: Route): number {
  return thinnerLeg({ market, route }, (l) => Math.min(l.openInterestUsd ?? 0, l.volume24hUsd ?? 0));
}

/** Warnings that make today's spread unreliable to act on: a closed market, a rate that just flipped, stale data. */
const UNRELIABLE_NOW: readonly RouteWarning[] = ["marketClosed", "fundingFlipped", "staleData"];

/**
 * 0: hedgeable with grade A or B; 1: hedgeable, ungraded or C, without an
 * unreliable-now warning; 2: hedgeable with one (closed market, flipped rate,
 * stale data); 3: not hedgeable (thin, stale or unreliable). While history is
 * still building almost every route is ungraded, so tier 2 keeps a closed stock
 * or a just-flipped rate from leading on its spread alone.
 */
function eligibility(r: Route): number {
  if (!r.hedgeable) return 3;
  if (r.grade === "A" || r.grade === "B") return 0;
  return r.warnings.some((w) => UNRELIABLE_NOW.includes(w)) ? 2 : 1;
}

/** Negative when `a` ranks first. Unreliable (not hedgeable) routes never come first for their funding. */
function compareRanked(sort: ScanSortKey, a: Ranked, b: Ranked): number {
  const ra = a.route;
  const rb = b.route;
  const unreliable = Number(!ra.hedgeable) - Number(!rb.hedgeable);
  switch (sort) {
    case "spread":
    case "asset":
      return eligibility(ra) - eligibility(rb) || rb.spread8h - ra.spread8h;
    case "aprDesc":
      return unreliable || rb.grossApr - ra.grossApr;
    case "aprAsc":
      return ra.grossApr - rb.grossApr;
    case "risk":
      return riskRank(ra) - riskRank(rb) || unreliable || rb.spread8h - ra.spread8h;
    case "liquidity":
      return routeLiquidityUsd(b.market, rb) - routeLiquidityUsd(a.market, ra) || rb.spread8h - ra.spread8h;
    case "openInterest":
      return thinnerLeg(b, (l) => l.openInterestUsd) - thinnerLeg(a, (l) => l.openInterestUsd) || rb.spread8h - ra.spread8h;
    case "volume":
      return thinnerLeg(b, (l) => l.volume24hUsd) - thinnerLeg(a, (l) => l.volume24hUsd) || rb.spread8h - ra.spread8h;
  }
}

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function matchesQuery(market: ScanMarket, q: string): boolean {
  return [market.asset.symbol, market.asset.name, ...market.legs.map((l) => l.symbol)].some((s) => s.toLowerCase().includes(q));
}

/**
 * Markets with at least one route after the selection and filters (route
 * type, hedgeable only, minimum Gross APR, outliers, category, search on
 * symbol, name or venue symbol), each with its routes ranked for `sort` and its best route
 * first, ranked by that best route ("asset" by name). A market's best route
 * is the best one meeting the minimum. The default ranks hedgeable routes
 * that meet liquidity and grade A or B first, then by spread, so thin or
 * unreliable markets never come first for high funding.
 */
export function scanRows(markets: readonly ScanMarket[], input: { selection: VenueSelection; filters: ScanFilters; sort: ScanSortKey }): ScanRowView[] {
  const { filters, sort } = input;
  const q = filters.query.trim().toLowerCase();
  const rows: ScanRowView[] = [];
  for (const market of markets) {
    if (filters.category !== "all" && market.category !== filters.category) continue;
    if (q && !matchesQuery(market, q)) continue;
    const routes = selectRoutes(market, input.selection).filter(
      (r) =>
        (filters.routeType === "all" || r.type === filters.routeType) &&
        (!filters.hedgeableOnly || r.hedgeable) &&
        r.grossApr >= filters.minApr &&
        (filters.showOutliers || !isOutlierRoute(r))
    );
    if (routes.length === 0) continue;
    routes.sort((a, b) => compareRanked(sort, { market, route: a }, { market, route: b }) || byKey(a.key, b.key));
    rows.push({ market, routes, best: routes[0] });
  }
  return rows.sort((a, b) => {
    if (sort === "asset") {
      return (
        a.market.asset.symbol.localeCompare(b.market.asset.symbol, "en", { sensitivity: "base" }) ||
        a.market.asset.name.localeCompare(b.market.asset.name, "en", { sensitivity: "base" }) ||
        byKey(a.market.key, b.market.key)
      );
    }
    return compareRanked(sort, { market: a.market, route: a.best }, { market: b.market, route: b.best }) || byKey(a.market.key, b.market.key);
  });
}

/** Background refresh order: rows already shown keep their places, new rows go after them, gone rows drop out. */
export function stableScanOrder(previousKeys: readonly string[], rows: readonly ScanRowView[]): ScanRowView[] {
  const byMarket = new Map(rows.map((r) => [r.market.key, r]));
  const kept = previousKeys.flatMap((k) => byMarket.get(k) ?? []);
  const seen = new Set(previousKeys);
  return [...kept, ...rows.filter((r) => !seen.has(r.market.key))];
}

// ---------------------------------------------------------------------------
// Wire format: GET /api/scan's body and the Scan page's first data

/** Digits kept in every non-integer number sent: far finer than anything Scan shows. */
export const WIRE_SIGNIFICANT_DIGITS = 6;

type Flag = 0 | 1;
type WireLeg = [
  venue: number,
  symbol: number,
  hourlyRate: number,
  intervalHours: number,
  venueSource: Flag,
  openInterestUsd: number | null,
  volume24hUsd: number | null,
  priceUsd: number | null,
  multiplier: number,
  spreadPercent: number | null,
  takerFeeBps: number | null,
  lowPrecision: Flag,
  dayAgoHourlyRate: number | null,
  historyHours: number,
];
type WireRoute = [
  long: number,
  short: number,
  /** Index into "ABC"; -1 while history is building. */
  grade: number,
  /** Bit i set: ROUTE_WARNINGS[i]. */
  warnings: number,
  notHedgeable: number[],
  /** Check and reason string indexes, in pairs. */
  failed: number[],
  persistence: [positiveHours: number, hours: number] | 0,
  volatilityApr: number | null,
  basis: number | null,
];
type WireMarket = [
  key: string,
  symbol: string,
  name: string,
  image: string,
  category: number,
  marketClosed: Flag,
  median: [medianApr: number, venues: number] | 0,
  legs: WireLeg[],
  routes: WireRoute[],
];

/**
 * ScanData packed for sending (some 5 MB as plain JSON): legs and routes as
 * tuples, repeated strings (symbols, reasons, check names) once in `strings`,
 * figures that follow from the legs (route keys, types, spreads, Gross APR,
 * fees, the 7-day example, summaries, trade pages, hedgeable, status) left out
 * and rebuilt by decodeScanData, and numbers rounded to WIRE_SIGNIFICANT_DIGITS.
 */
export type ScanWire = {
  fetchedAt: number;
  historyAt: number | null;
  venues: ScanVenue[];
  strings: string[];
  markets: WireMarket[];
};

const CATEGORIES: readonly ScanCategory[] = ["crypto", "stocks", "commodities"];
const ROUTE_WARNINGS: readonly RouteWarning[] = ["marketClosed", "fundingFlipped", "lowLiquidity", "staleData", "limitedHistory"];
const GRADES: readonly Grade[] = ["A", "B", "C"];

function rounded<T extends number | null>(x: T): T {
  return (x === null || Number.isInteger(x) ? x : Number(x.toPrecision(WIRE_SIGNIFICANT_DIGITS))) as T;
}

export function encodeScanData(data: ScanData): ScanWire {
  const strings: string[] = [];
  const index = new Map<string, number>();
  const s = (text: string) => {
    let i = index.get(text);
    if (i === undefined) {
      i = strings.push(text) - 1;
      index.set(text, i);
    }
    return i;
  };
  const venueIndex = new Map(data.venues.map((v, i) => [v.id, i]));
  const markets = data.markets.map((m): WireMarket => [
    m.key,
    m.asset.symbol,
    m.asset.name,
    m.asset.image,
    CATEGORIES.indexOf(m.category),
    m.marketClosed ? 1 : 0,
    m.median ? [rounded(m.median.medianApr), m.median.venues] : 0,
    m.legs.map((l): WireLeg => [
      venueIndex.get(l.venueId)!,
      s(l.symbol),
      rounded(l.hourlyRate),
      l.intervalHours,
      l.source === "venue" ? 1 : 0,
      rounded(l.openInterestUsd),
      rounded(l.volume24hUsd),
      rounded(l.priceUsd),
      l.multiplier,
      rounded(l.spreadPercent),
      l.takerFeeBps,
      l.lowPrecision ? 1 : 0,
      rounded(l.dayAgoHourlyRate),
      l.historyHours,
    ]),
    m.routes.map((r): WireRoute => [
      r.long,
      r.short,
      r.grade === null ? -1 : GRADES.indexOf(r.grade),
      r.warnings.reduce((bits, w) => bits | (1 << ROUTE_WARNINGS.indexOf(w)), 0),
      r.notHedgeable.map(s),
      r.failed.flatMap((f) => [s(f.check), s(f.reason)]),
      r.persistence ? [r.persistence.positiveHours, r.persistence.hours] : 0,
      rounded(r.volatilityApr),
      rounded(r.basis),
    ]),
  ]);
  return { fetchedAt: data.fetchedAt, historyAt: data.historyAt, venues: data.venues, strings, markets };
}

export function decodeScanData(wire: ScanWire): ScanData {
  const { strings, venues } = wire;
  const markets = wire.markets.map(([key, symbol, name, image, category, marketClosed, median, wireLegs, wireRoutes]): ScanMarket => {
    const legs = wireLegs.map(
      ([venue, sym, hourlyRate, intervalHours, venueSource, oi, volume, priceUsd, multiplier, spreadPercent, takerFeeBps, lowPrecision, dayAgo, historyHours]): ScanLeg => {
        const venueId = venues[venue].id;
        return {
          venueId,
          symbol: strings[sym],
          hourlyRate,
          ratePerInterval: hourlyRate * intervalHours,
          intervalHours,
          source: venueSource ? "venue" : "coingecko",
          openInterestUsd: oi,
          volume24hUsd: volume,
          priceUsd,
          multiplier,
          spreadPercent,
          takerFeeBps,
          lowPrecision: lowPrecision === 1,
          tradeUrl: venueById(venueId)?.tradeUrl(strings[sym]) ?? "",
          dayAgoHourlyRate: dayAgo,
          historyHours,
        };
      }
    );
    const venueName = (leg: number) => venues.find((v) => v.id === legs[leg].venueId)?.name ?? legs[leg].venueId;
    const routes = wireRoutes.map(([long, short, grade, warnings, notHedgeable, failed, persistence, volatilityApr, basis]): Route => {
      const decodedGrade = grade < 0 ? null : GRADES[grade];
      const decodedPersistence = persistence ? { positiveHours: persistence[0], hours: persistence[1] } : null;
      const failedChecks: FailedCheck[] = [];
      for (let i = 0; i < failed.length; i += 2) failedChecks.push({ check: strings[failed[i]] as FailedCheck["check"], reason: strings[failed[i + 1]] });
      return {
        ...derivedFigures(key, legs, long, short, (decodedPersistence?.hours ?? 0) >= HISTORY_MIN_HOURS),
        hedgeable: notHedgeable.length === 0,
        notHedgeable: notHedgeable.map((i) => strings[i]),
        grade: decodedGrade,
        status: decodedGrade === null ? "building" : "graded",
        failed: failedChecks,
        summary: routeSummary({ grade: decodedGrade, persistence: decodedPersistence, basis }, legs[long], legs[short], venueName(long), venueName(short)),
        warnings: ROUTE_WARNINGS.filter((_, i) => warnings & (1 << i)),
        persistence: decodedPersistence,
        volatilityApr,
        basis,
      };
    });
    return {
      key,
      asset: { key, kind: key.startsWith("rwa:") ? "rwa" : "coin", symbol, name, image },
      category: CATEGORIES[category],
      marketClosed: marketClosed === 1,
      median: median ? { medianApr: median[0], venues: median[1] } : null,
      legs,
      routes,
    };
  });
  return { fetchedAt: wire.fetchedAt, historyAt: wire.historyAt, venues, markets };
}
