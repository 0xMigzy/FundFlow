// Pure functions behind the Spot + perp and Perp + perp scanners.
import type { Asset, Market } from "@/lib/discover-model";
import {
  gradeMarket,
  gradePair,
  LIQUIDITY_MIN_OPEN_INTEREST_USD,
  LIQUIDITY_MIN_VOLUME_24H_USD,
  pairHistory,
  type FailedCheck,
  type Grade,
  type PairGrade,
  type PairHistory,
} from "@/lib/grades";
import { MAX_MARGIN_PEG_GAP, marginOptionsFor } from "@/lib/efficient-option";
import { checkFacts, failedChecks, hedgeChecks, NO_CHECK_INPUTS, type CheckInputs, type HedgeChecks } from "@/lib/hedge-checks";
import type { HedgeRowFigures, MarginOption } from "@/lib/hedge-row";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import {
  bpsOfUsd,
  breakEvenDays,
  comparablePrices,
  dailyEarnedUsd,
  efficientCapitalUsd,
  fundingAprFromHourlyRate,
  fundingFlipped,
  netApr,
  hedgeReturn,
  standardCapitalUsd,
  paidDays,
  pairFeesBps,
  priceDifference,
  recommendedMinimumUsd,
  spotPerpFeesBps,
  spreadApr,
  spreadPerDayUsd,
} from "@/lib/math";
import { SPOT_QUOTE_MAX_AGE_SECONDS, type SpotQuote } from "@/lib/spot-quotes";
import {
  historyKey,
  HOLD_DAYS,
  marketUrl,
  PERP_PERP_SIZE_USD,
  SPOT_PERP_SIZE_USD,
  SPOT_PERP_VENUE_ID,
  type VenueId,
  type VenueType,
} from "@/lib/venues";

/** Market data older than this shows "Data delayed". */
export const DATA_DELAYED_AFTER_MS = 5 * 60_000;

export function isDataDelayed(fetchedAtMs: number, nowMs: number): boolean {
  return nowMs - fetchedAtMs > DATA_DELAYED_AFTER_MS;
}

export type Flag = "thinBook" | "fundingFlipped" | "marketClosed" | "lowPrecision" | "checkBeforeTrading";

/** A pair's spread APR above this (1 = 100%) is more often a data or contract mismatch than a trade: it shows "Check before trading". */
export const CHECK_SPREAD_APR_ABOVE = 1;

export type ScannerAsset = Pick<Asset, "key" | "kind" | "symbol" | "name" | "image">;
export type ScannerVenue = { id: VenueId; name: string };

export type SpotRow = HedgeRowFigures & {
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
  /** All hedge costs in bps of the amount: Phoenix taker fee twice, its spread, the Jupiter round trip (of the margin token, for a row with one). */
  feesBps: number;
  /** The Phoenix part of feesBps: taker fee twice and its spread. A margin token's fees are this plus its spotCostBps. */
  perpFeesBps: number;
  breakEvenDays: number | null;
  /**
   * Smallest size where the fees actually paid (feesBps, plus the open and
   * close network fees) stay under a quarter of 30 days of funding + staking;
   * null when no size gets there or the network fee isn't known.
   */
  recommendedMinimumUsd: number | null;
  /** SOL's price (via CoinGecko) the network fees were converted at, so the dialog can price a quote's real fee; null when unknown. */
  solUsd: number | null;
  netApr: number;
  /** Net yearly return (staking included) on everything the hedge ties up: capitalPer1000Usd per $1,000. */
  returnOnCapital: number | null;
  /** CoinGecko checks on a $1,000 hedge; the preview reruns them for the amount you enter. */
  checks: HedgeChecks;
  /** What the checks read, for that rerun; null without CoinGecko data. */
  checkInputs: CheckInputs | null;
  /** graded, or building while the market has under 7 days of history. */
  status: "graded" | "building";
  grade: Grade | null;
  failed: FailedCheck[];
  /** The grade in plain words: "B: funding paid 6 of 7 days, exit liquidity $2.1M, peg gap 0.3%". */
  summary: string;
  flags: Flag[];
};

const pickAsset = ({ key, kind, symbol, name, image }: ScannerAsset): ScannerAsset => ({ key, kind, symbol, name, image });
const pickVenue = (m: { venue: ScannerVenue }): ScannerVenue => ({ id: m.venue.id, name: m.venue.name });

/** How far the Jupiter spot price may sit from Phoenix's price before the token doesn't count as the same asset. */
export const SPOT_PRICE_MAX_DEVIATION = 0.05;

/**
 * The spot leg can be bought on Jupiter: a round-trip quote, under the maximum
 * age, for the coin's current Solana mint, which Jupiter verifies, at a price
 * that tracks the Phoenix perp. Checked by mint, not by ticker.
 */
export function isSpotLegVerified(quote: SpotQuote | undefined, mint: string | undefined, nowSeconds: number): boolean {
  if (!quote || !mint || quote.mint !== mint || !quote.verified) return false;
  if (nowSeconds - quote.quotedAt > SPOT_QUOTE_MAX_AGE_SECONDS) return false;
  if (quote.spotPriceUsd === null || quote.perpPriceUsd === null || quote.perpPriceUsd <= 0) return false;
  return Math.abs(priceDifference(quote.spotPriceUsd, quote.perpPriceUsd)) <= SPOT_PRICE_MAX_DEVIATION;
}

/** The hedge every row's figures are worked out on, and the $1,000 capitalPer1000Usd is quoted for. */
const PER_1000_USD = 1_000;

/** The recommended minimum keeps fees under this share of this many days' earnings. */
export const MINIMUM_WINDOW_DAYS = 30;
export const MINIMUM_MAX_FEE_SHARE = 0.25;

type RowContext = {
  weeks: Record<string, number[] | null>;
  dayAgoRates?: Record<string, number>;
  usOpen: boolean;
  fixedFeesUsd: number | null;
  solUsd: number | null;
};

const rowContext = (input: {
  weeks: Record<string, number[] | null>;
  dayAgoRates?: Record<string, number>;
  now: Date;
  fixedFeesUsd?: number | null;
  solUsd?: number | null;
}): RowContext => ({
  weeks: input.weeks,
  dayAgoRates: input.dayAgoRates,
  usOpen: isUsStockMarketOpen(input.now),
  fixedFeesUsd: input.fixedFeesUsd ?? null,
  solUsd: input.solUsd ?? null,
});

/** One Spot + perp row on a Phoenix market: fees, break-even, net APR and return on capital (staking included), checks and grade. */
function hedgeRow(
  m: Market,
  ctx: RowContext,
  row: { key: string; spotCostBps: number; checks: HedgeChecks; checkInputs: CheckInputs | null; capitalUsd: number; figures: HedgeRowFigures }
): SpotRow {
  const marketKey = historyKey(m.venue.id, m.symbol);
  const equity = m.asset.assetType === "stock" || m.asset.assetType === "etf";
  const dayAgo = ctx.dayAgoRates?.[marketKey];
  const flags: Flag[] = [];
  if (isThin(m)) flags.push("thinBook");
  if (dayAgo !== undefined && fundingFlipped(m.hourlyRate, dayAgo)) flags.push("fundingFlipped");
  if (equity && !ctx.usOpen) flags.push("marketClosed");

  const perp = { perpTakerFeeBps: m.venue.takerFeeBps, perpSpreadPercent: m.spreadPercent ?? 0 };
  const feesBps = spotPerpFeesBps({ ...perp, spotCostBps: row.spotCostBps });
  const feesUsd = bpsOfUsd(SPOT_PERP_SIZE_USD, feesBps);
  const staking = row.figures.stakingYield ?? 0;
  const projected = hedgeReturn({
    amountUsd: SPOT_PERP_SIZE_USD,
    hourlyRate: m.hourlyRate,
    stakingYield: row.figures.stakingYield,
    feesUsd,
    capitalUsd: row.capitalUsd,
    holdDays: HOLD_DAYS,
  });
  const days = breakEvenDays(feesUsd, dailyEarnedUsd(SPOT_PERP_SIZE_USD, m.hourlyRate, staking));
  const history = ctx.weeks[marketKey] ?? null;
  const graded = gradeMarket({
    coingeckoFailed: failedChecks(row.checks),
    history,
    openInterestUsd: m.openInterestUsd,
    volume24hUsd: m.volume24hUsd,
    spreadPercent: m.spreadPercent,
    breakEvenDays: days,
    marketClosed: equity ? !ctx.usOpen : null,
  });
  return {
    key: row.key,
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
    perpFeesBps: spotPerpFeesBps({ ...perp, spotCostBps: 0 }),
    breakEvenDays: days,
    recommendedMinimumUsd:
      ctx.fixedFeesUsd === null
        ? null
        : recommendedMinimumUsd({
            feesBps,
            fixedFeesUsd: ctx.fixedFeesUsd,
            hourlyRate: m.hourlyRate,
            stakingYield: row.figures.stakingYield,
            windowDays: MINIMUM_WINDOW_DAYS,
            maxFeeShare: MINIMUM_MAX_FEE_SHARE,
          }),
    solUsd: ctx.solUsd,
    netApr: projected.netApr,
    returnOnCapital: projected.returnOnCapital,
    checks: row.checks,
    checkInputs: row.checkInputs,
    status: graded.grade === null ? "building" : "graded",
    grade: graded.grade,
    failed: graded.failed,
    summary: gradeSummary(graded.grade, checkFacts(row.checks, history ? paidDays(history) : null)),
    flags,
    ...row.figures,
  };
}

/**
 * Spot + perp: one standard row (USDC margin) per Phoenix market where shorts
 * are paid and whose spot token passes the Jupiter checks, best net APR first.
 * Fees, break-even and net APR don't depend on the amount: every cost and the
 * funding scale with it. Each row carries the margin tokens its perp takes.
 */
export function buildSpotRows(input: {
  markets: readonly Market[];
  weeks: Record<string, number[] | null>;
  quotes: Record<string, SpotQuote>;
  /** Solana mint of each asset's spot token, from CoinGecko. */
  spotMints: Record<string, string>;
  now: Date;
  /** Hourly funding rate per history key from the snapshot nearest 24 hours ago. */
  dayAgoRates?: Record<string, number>;
  /** CoinGecko check inputs per asset key (see src/lib/hedge-checks.ts). */
  checkInputs?: Record<string, CheckInputs>;
  /** Every margin token Phoenix's registry maps to a perp (src/lib/efficient-option.ts marginOption). */
  marginOptions?: readonly MarginOption[];
  /** Estimated network fees to open and close a hedge, in USD; null when unknown. */
  fixedFeesUsd?: number | null;
  solUsd?: number | null;
}): SpotRow[] {
  const ctx = rowContext(input);
  const nowSeconds = input.now.getTime() / 1000;
  const rows: SpotRow[] = [];
  for (const m of input.markets) {
    if (m.venue.id !== SPOT_PERP_VENUE_ID || m.apr <= 0) continue;
    const quote = input.quotes[m.asset.key];
    if (!quote || !isSpotLegVerified(quote, input.spotMints[m.asset.key], nowSeconds)) continue;
    const inputs = input.checkInputs?.[m.asset.key] ?? null;
    const checks = hedgeChecks({
      ...(inputs ?? NO_CHECK_INPUTS),
      apr: m.apr,
      hourlyRate: m.hourlyRate,
      amountUsd: SPOT_PERP_SIZE_USD,
      tokenised: m.asset.kind === "rwa",
    });
    rows.push(
      hedgeRow(m, ctx, {
        key: historyKey(m.venue.id, m.symbol),
        spotCostBps: quote.costBps,
        checks,
        checkInputs: inputs,
        capitalUsd: standardCapitalUsd(SPOT_PERP_SIZE_USD),
        figures: {
          margin: "USDC",
          kind: "standard",
          stakingYield: null,
          capitalPer1000Usd: standardCapitalUsd(PER_1000_USD),
          marginOption: null,
          marginOptions: marginOptionsFor(input.marginOptions ?? [], m.symbol),
        },
      })
    );
  }
  return rows.sort((a, b) => b.netApr - a.netApr || b.apr - a.apr);
}

/**
 * Staked and efficient hedges: for each margin option, one row on the Phoenix
 * market it backs, whether or not the coin has a Solana spot row. Fees are
 * Phoenix's (taker twice, spread) plus a $1,000 Jupiter round trip of the
 * margin token (no row without that quote). The checks read the market's coin
 * (will it last, entry basis against its CoinGecko price) and the margin token
 * (exit liquidity, peg). Best return on capital first.
 */
export function buildEfficientRows(input: {
  markets: readonly Market[];
  weeks: Record<string, number[] | null>;
  now: Date;
  dayAgoRates?: Record<string, number>;
  marginOptions: readonly MarginOption[];
  /** CoinGecko check inputs per asset key: the market median, Phoenix's mark and the coin's price. */
  checkInputs?: Record<string, CheckInputs>;
  fixedFeesUsd?: number | null;
  solUsd?: number | null;
}): SpotRow[] {
  const ctx = rowContext(input);
  const rows: SpotRow[] = [];
  for (const option of input.marginOptions) {
    if (option.spotCostBps === null) continue;
    const m = input.markets.find((x) => x.venue.id === SPOT_PERP_VENUE_ID && x.symbol.toUpperCase() === option.perpSymbol);
    if (!m || m.apr <= 0) continue;
    const inputs: CheckInputs = { ...(input.checkInputs?.[m.asset.key] ?? NO_CHECK_INPUTS), liquidityUsd: option.exitLiquidityUsd, rwaUsd: null };
    const checks = hedgeChecks({
      ...inputs,
      apr: m.apr,
      hourlyRate: m.hourlyRate,
      amountUsd: SPOT_PERP_SIZE_USD,
      tokenised: false,
      marginPeg: option.peg && { symbol: option.margin, limit: MAX_MARGIN_PEG_GAP, ...option.peg },
    });
    rows.push(
      hedgeRow(m, ctx, {
        key: `${historyKey(m.venue.id, m.symbol)}:${option.margin}`,
        spotCostBps: option.spotCostBps,
        checks,
        checkInputs: inputs,
        capitalUsd: efficientCapitalUsd(SPOT_PERP_SIZE_USD, option.discountBps),
        figures: {
          margin: option.margin,
          kind: option.kind,
          stakingYield: option.kind === "staked" ? option.stakingYield : null,
          capitalPer1000Usd: efficientCapitalUsd(PER_1000_USD, option.discountBps),
          marginOption: option,
          marginOptions: marginOptionsFor(input.marginOptions, option.perpSymbol),
        },
      })
    );
  }
  return rows.sort((a, b) => (b.returnOnCapital ?? -Infinity) - (a.returnOnCapital ?? -Infinity) || b.netApr - a.netApr);
}

/** One margin a Hedges row offers: the row it makes and whether FundFlow can build it now. */
export type MarginChoice = { margin: string; row: SpotRow; buildable: boolean };

/** One market on the Hedges page: its margins (LSTs best return first, the coin, USDC last) and the one recommended. */
export type HedgeMarket = { key: string; choices: MarginChoice[]; recommended: MarginChoice };

const roc = (r: SpotRow) => r.returnOnCapital ?? -Infinity;

/**
 * Standard rows (USDC) and margin-token rows grouped per Phoenix market. The
 * recommended margin has the highest return on capital among those that can
 * be built (USDC always can); markets rank by it, best first.
 */
export function hedgeMarkets(rows: readonly SpotRow[], efficientRows: readonly SpotRow[]): HedgeMarket[] {
  const byMarket = new Map<string, MarginChoice[]>();
  for (const row of [...efficientRows, ...rows]) {
    const key = historyKey(row.venue.id, row.symbol);
    const list = byMarket.get(key) ?? [];
    if (list.some((c) => c.margin === row.margin)) continue;
    list.push({ margin: row.margin, row, buildable: row.marginOption?.buildable ?? true });
    byMarket.set(key, list);
  }
  const order = (c: MarginChoice) => (c.row.kind === "staked" ? 0 : c.row.kind === "efficient" ? 1 : 2);
  const markets = [...byMarket].map(([key, list]): HedgeMarket => {
    const choices = list.sort((a, b) => order(a) - order(b) || roc(b.row) - roc(a.row));
    const buildable = choices.filter((c) => c.buildable);
    const pool = buildable.length > 0 ? buildable : choices;
    const recommended = pool.reduce((best, c) => (roc(c.row) > roc(best.row) ? c : best));
    return { key, choices, recommended };
  });
  return markets.sort((a, b) => roc(b.recommended.row) - roc(a.recommended.row) || b.recommended.row.netApr - a.recommended.row.netApr);
}

/** "JitoSOL · recommended · earns staking", "SOL · opens after mainnet test", "USDC". */
export function marginChoiceLabel(choice: Pick<MarginChoice, "margin" | "buildable"> & { row: Pick<SpotRow, "kind"> }, recommended: boolean): string {
  return [
    choice.margin,
    recommended ? "recommended" : null,
    choice.row.kind === "staked" ? "earns staking" : null,
    choice.buildable ? null : "opens after mainnet test",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "B: funding paid 6 of 7 days, exit liquidity $2.1M" or "Building history: exit liquidity $2.1M". */
export function gradeSummary(grade: Grade | null, facts: readonly string[]): string {
  const head = grade ?? "Building history";
  return facts.length ? `${head}: ${facts.join(", ")}` : head;
}

/**
 * Discover's pick: the scanner's first coin (or TradFi market) that still pays
 * after fees. Rows are already in the scanner's order.
 */
export function topSpotRow(rows: readonly SpotRow[], kind: ScannerAsset["kind"]): SpotRow | null {
  return rows.find((r) => r.asset.kind === kind && r.netApr > 0) ?? null;
}

// ---------------------------------------------------------------------------
// Perp + perp

/** A venue as Perp + perp shows it; sent to the browser. */
export type PairVenue = {
  id: string;
  name: string;
  type: VenueType;
  logo: string | null;
  takerFeeBps: number;
};

/** One market that can be a pair leg; sent to the browser, which re-pairs as venues are ticked. */
export type PairMarket = {
  /** Asset key, e.g. "coin:solana" or "rwa:apple". */
  asset: string;
  venue: string;
  symbol: string;
  /** Funding as a fraction per hour, from the market's own interval. */
  hourlyRate: number;
  openInterestUsd: number;
  volume24hUsd: number;
  spreadPercent: number | null;
  priceUsd: number | null;
  /** An hourly rate the venue rounds to 0.0001%: shown, never ranked at the top. */
  lowPrecision: boolean;
  /** This market's taker fee in bps. */
  takerFeeBps: number;
};

export type PairAsset = ScannerAsset & {
  /** True or false for stocks and ETFs (US market hours); null for everything else. */
  marketClosed: boolean | null;
};

/**
 * A possible pair, as a tuple to keep the browser's payload small: indexes into
 * PairUniverse.markets (short where funding is higher), then its spread history
 * (hours recorded, the hours since the first of them, share of them the spread
 * paid, APR standard deviation); 0 hours means none yet.
 */
export type PairCandidate = readonly [short: number, long: number, hours: number, spanHours: number, positiveShare: number, aprStdDev: number];

const historyOf = (c: PairCandidate): PairHistory | null =>
  c[2] > 0 ? { hours: c[2], spanHours: c[3], positiveShare: c[4], aprStdDev: c[5] } : null;

export type PairUniverse = {
  assets: Record<string, PairAsset>;
  markets: PairMarket[];
  candidates: PairCandidate[];
};

export type PairLeg = {
  venue: PairVenue;
  symbol: string;
  marketUrl: string;
  apr: number;
  openInterestUsd: number;
  lowPrecision: boolean;
};

export type PairRow = {
  key: string;
  asset: PairAsset;
  short: PairLeg;
  long: PairLeg;
  spreadApr: number;
  /** Spread APR after both venues' taker fees to open and close, over a HOLD_DAYS hold. */
  netApr: number;
  /** Net yearly return on the margin both legs tie up (the size on each side). */
  returnOnCapital: number | null;
  feesBps: number;
  sizeUsd: number;
  dailyUsd: number;
  breakEvenDays: number | null;
  /** (short − long) ÷ long price; null when a price is missing or the legs quote different units. */
  priceDifference: number | null;
  /** thinBook: a leg under the liquidity minimums; lowPrecision: a leg's hourly rate is rounded by its venue. */
  flags: Flag[];
  grade: PairGrade;
};

const isThin = (m: { openInterestUsd: number; volume24hUsd: number }) =>
  m.openInterestUsd < LIQUIDITY_MIN_OPEN_INTEREST_USD || m.volume24hUsd < LIQUIDITY_MIN_VOLUME_24H_USD;

/**
 * Every possible pair per asset: two markets on different venues, at least one
 * of them on a Solana venue, short where funding is higher. `weeks` holds each
 * market's last 168 hourly rates (by historyKey) for the spread's history.
 */
export function pairCandidates(
  markets: readonly PairMarket[],
  isSolanaVenue: (venueId: string) => boolean,
  weeks: Record<string, readonly (number | null)[]>
): PairCandidate[] {
  const byAsset = new Map<string, number[]>();
  markets.forEach((m, i) => byAsset.set(m.asset, [...(byAsset.get(m.asset) ?? []), i]));
  const candidates: PairCandidate[] = [];
  for (const group of byAsset.values()) {
    for (let a = 0; a < group.length; a++) {
      for (let b = a + 1; b < group.length; b++) {
        const [x, y] = [markets[group[a]], markets[group[b]]];
        if (x.venue === y.venue || x.hourlyRate === y.hourlyRate) continue;
        if (!isSolanaVenue(x.venue) && !isSolanaVenue(y.venue)) continue;
        const [short, long] = x.hourlyRate > y.hourlyRate ? [group[a], group[b]] : [group[b], group[a]];
        const sw = weeks[historyKey(markets[short].venue, markets[short].symbol)];
        const lw = weeks[historyKey(markets[long].venue, markets[long].symbol)];
        const h = sw && lw ? pairHistory(sw, lw) : null;
        // Rounded to what the steady check can tell apart.
        candidates.push(
          h ? [short, long, h.hours, h.spanHours, Number(h.positiveShare.toFixed(3)), Number(h.aprStdDev.toFixed(4))] : [short, long, 0, 0, 0, 0]
        );
      }
    }
  }
  return candidates;
}

/** 0: deep books and precise rates; 1: a thin leg; 2: a leg whose venue rounds its hourly rate (never ranked at the top). */
function tier(row: Pick<PairRow, "flags">): number {
  return row.flags.includes("lowPrecision") ? 2 : row.flags.includes("thinBook") ? 1 : 0;
}

function toRow(universe: PairUniverse, venues: Record<string, PairVenue>, c: PairCandidate): PairRow | null {
  const s = universe.markets[c[0]];
  const l = universe.markets[c[1]];
  const asset = universe.assets[s.asset];
  const sv = venues[s.venue];
  const lv = venues[l.venue];
  if (!asset || !sv || !lv) return null;
  const spreadHourly = s.hourlyRate - l.hourlyRate;
  const spread = spreadApr(fundingAprFromHourlyRate(s.hourlyRate), fundingAprFromHourlyRate(l.hourlyRate));
  const feesBps = pairFeesBps(s.takerFeeBps, l.takerFeeBps);
  const feesUsd = bpsOfUsd(PERP_PERP_SIZE_USD, feesBps);
  const daily = spreadPerDayUsd(PERP_PERP_SIZE_USD, spread);
  const days = breakEvenDays(feesUsd, daily);
  const flags: Flag[] = [];
  if (isThin(s) || isThin(l)) flags.push("thinBook");
  if (s.lowPrecision || l.lowPrecision) flags.push("lowPrecision");
  if (asset.marketClosed) flags.push("marketClosed");
  if (spread > CHECK_SPREAD_APR_ABOVE) flags.push("checkBeforeTrading");
  const leg = (m: PairMarket, venue: PairVenue): PairLeg => ({
    venue,
    symbol: m.symbol,
    marketUrl: marketUrl(venue.id as VenueId, m.symbol),
    apr: fundingAprFromHourlyRate(m.hourlyRate),
    openInterestUsd: m.openInterestUsd,
    lowPrecision: m.lowPrecision,
  });
  return {
    key: `${s.asset}|${s.venue}|${l.venue}`,
    asset,
    short: leg(s, sv),
    long: leg(l, lv),
    spreadApr: spread,
    netApr: netApr({ amountUsd: PERP_PERP_SIZE_USD, hourlyRate: spreadHourly, feesUsd, holdDays: HOLD_DAYS }),
    returnOnCapital: hedgeReturn({
      amountUsd: PERP_PERP_SIZE_USD,
      hourlyRate: spreadHourly,
      stakingYield: null,
      feesUsd,
      capitalUsd: 2 * PERP_PERP_SIZE_USD,
      holdDays: HOLD_DAYS,
    }).returnOnCapital,
    feesBps,
    sizeUsd: PERP_PERP_SIZE_USD,
    dailyUsd: daily,
    breakEvenDays: days,
    priceDifference:
      s.priceUsd !== null && l.priceUsd !== null && comparablePrices(s.priceUsd, l.priceUsd)
        ? priceDifference(s.priceUsd, l.priceUsd)
        : null,
    flags,
    grade: gradePair({
      history: historyOf(c),
      legs: [
        { role: "Short", openInterestUsd: s.openInterestUsd, volume24hUsd: s.volume24hUsd, spreadPercent: s.spreadPercent },
        { role: "Long", openInterestUsd: l.openInterestUsd, volume24hUsd: l.volume24hUsd, spreadPercent: l.spreadPercent },
      ],
      breakEvenDays: days,
      marketClosed: asset.marketClosed,
    }),
  };
}

/** A candidate's place in the ranking without building its row: tier, then net APR. */
function score(universe: PairUniverse, c: PairCandidate): { tier: number; netApr: number } {
  const s = universe.markets[c[0]];
  const l = universe.markets[c[1]];
  const feesUsd = bpsOfUsd(PERP_PERP_SIZE_USD, pairFeesBps(s.takerFeeBps, l.takerFeeBps));
  return {
    tier: s.lowPrecision || l.lowPrecision ? 2 : isThin(s) || isThin(l) ? 1 : 0,
    netApr: netApr({ amountUsd: PERP_PERP_SIZE_USD, hourlyRate: s.hourlyRate - l.hourlyRate, feesUsd, holdDays: HOLD_DAYS }),
  };
}

/**
 * Perp + perp: each coin's best pair among the ticked venues, best first.
 * Best = deep books and precise rates first, then the highest net APR after
 * both venues' taker fees. Every pair has a Solana leg (see pairCandidates).
 */
export function bestPairs(universe: PairUniverse, venues: Record<string, PairVenue>, isOn: (venueId: string) => boolean): PairRow[] {
  const best = new Map<string, { candidate: PairCandidate; tier: number; netApr: number }>();
  for (const c of universe.candidates) {
    const s = universe.markets[c[0]];
    const l = universe.markets[c[1]];
    if (!isOn(s.venue) || !isOn(l.venue)) continue;
    const ranked = score(universe, c);
    const current = best.get(s.asset);
    if (!current || ranked.tier < current.tier || (ranked.tier === current.tier && ranked.netApr > current.netApr)) {
      best.set(s.asset, { candidate: c, ...ranked });
    }
  }
  return [...best.values()]
    .flatMap((b) => toRow(universe, venues, b.candidate) ?? [])
    .sort((a, b) => tier(a) - tier(b) || b.netApr - a.netApr);
}

/** Discover's pick: the scanner's first pair, skipping any it asks to check before trading. */
export function topPair(rows: readonly PairRow[]): PairRow | null {
  return rows.find((r) => !r.flags.includes("checkBeforeTrading")) ?? null;
}

// ---------------------------------------------------------------------------
// Filters

export type MarketType = "crypto" | "tradfi" | "all";

export type RowFilters = {
  query: string;
  marketType: MarketType;
  /** Starred asset keys when "Watchlist only" is on; null when it's off. */
  watchlist: readonly string[] | null;
};

export function filterRows<T extends { asset: ScannerAsset }>(rows: readonly T[], f: RowFilters): T[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !r.asset.symbol.toLowerCase().includes(q) && !r.asset.name.toLowerCase().includes(q)) return false;
    if (f.marketType === "crypto" && r.asset.kind !== "coin") return false;
    if (f.marketType === "tradfi" && r.asset.kind !== "rwa") return false;
    if (f.watchlist && !f.watchlist.includes(r.asset.key)) return false;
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
