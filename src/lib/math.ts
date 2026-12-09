// Every number FundFlow shows is computed and formatted here.
// Rates are fractions unless a name says otherwise: 0.0001 = 0.01%.

const HOURS_PER_DAY = 24;
const DAYS_PER_YEAR = 365;
const HOURS_PER_YEAR = HOURS_PER_DAY * DAYS_PER_YEAR;
const BPS = 10_000;

// ---------------------------------------------------------------------------
// Rates

/** CoinGecko reports funding as a percentage per funding interval; returns a fraction per hour. */
export function hourlyRateFromPercent(percentPerInterval: number, intervalHours: number): number {
  return percentPerInterval / 100 / intervalHours;
}

/** Funding APR = hourly rate × 24 × 365. Sign is kept: negative means shorts pay longs. */
export function fundingAprFromHourlyRate(hourlyRate: number): number {
  return hourlyRate * HOURS_PER_YEAR;
}

/** Spread APR (perp + perp) = short venue APR − long venue APR. */
export function spreadApr(shortApr: number, longApr: number): number {
  return shortApr - longApr;
}

/** Change between two APRs in percentage points (0.58 vs 0.22 → 36). */
export function aprChangePoints(nowApr: number, thenApr: number): number {
  return (nowApr - thenApr) * 100;
}

/** True when funding changed direction: who pays whom is now the other way round. */
export function fundingFlipped(nowApr: number, thenApr: number): boolean {
  return (nowApr > 0 && thenApr < 0) || (nowApr < 0 && thenApr > 0);
}

/** Arithmetic mean; null for an empty list. */
export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Share of values above zero (0…1); null for an empty list. */
export function positiveShare(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.filter((v) => v > 0).length / values.length;
}

/** Population standard deviation; null for an empty list. */
export function standardDeviation(values: readonly number[]): number | null {
  const avg = mean(values);
  if (avg === null) return null;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - avg) ** 2, 0) / values.length);
}

// ---------------------------------------------------------------------------
// Money

/** What a short earns from funding in one day: amount × hourly rate × 24. */
export function dailyFundingUsd(amountUsd: number, hourlyRate: number): number {
  return amountUsd * hourlyRate * HOURS_PER_DAY;
}

/** Funding earned over `days`, assuming today's rate holds. */
export function fundingOverDaysUsd(amountUsd: number, hourlyRate: number, days: number): number {
  return dailyFundingUsd(amountUsd, hourlyRate) * days;
}

/** Spread per day (perp + perp) = size × spread APR ÷ 365. */
export function spreadPerDayUsd(sizeUsd: number, spreadAprValue: number): number {
  return (sizeUsd * spreadAprValue) / DAYS_PER_YEAR;
}

/** A fee in basis points applied to an amount. */
export function bpsOfUsd(amountUsd: number, bps: number): number {
  return (amountUsd * bps) / BPS;
}

/** Fee in basis points of an amount (inverse of bpsOfUsd). */
export function usdAsBps(feeUsd: number, amountUsd: number): number {
  return (feeUsd / amountUsd) * BPS;
}

/** Round-trip cost of the spot leg: what you put in minus what you would get back. */
export function roundTripCostUsd(spentUsd: number, returnedUsd: number): number {
  return spentUsd - returnedUsd;
}

/**
 * All-in cost of a spot + perp hedge: perp taker fee to open and to close, the
 * perp bid-ask spread (crossed half on entry, half on exit) and the spot round trip.
 */
export function spotPerpFeesUsd(input: {
  amountUsd: number;
  perpTakerFeeBps: number;
  perpSpreadPercent: number;
  spotRoundTripUsd: number;
}): number {
  const perpTrading = bpsOfUsd(input.amountUsd, 2 * input.perpTakerFeeBps);
  const perpSpread = (input.amountUsd * input.perpSpreadPercent) / 100;
  return perpTrading + perpSpread + input.spotRoundTripUsd;
}

/** Days until funding has paid back the fees; null when funding earns nothing. */
export function breakEvenDays(feesUsd: number, dailyUsd: number): number | null {
  if (dailyUsd <= 0) return null;
  return feesUsd / dailyUsd;
}

/** Net APR = (funding over the hold − fees) ÷ amount × 365 ÷ hold days. */
export function netApr(input: {
  amountUsd: number;
  hourlyRate: number;
  feesUsd: number;
  holdDays: number;
}): number {
  const earned = fundingOverDaysUsd(input.amountUsd, input.hourlyRate, input.holdDays);
  return ((earned - input.feesUsd) / input.amountUsd) * (DAYS_PER_YEAR / input.holdDays);
}

/** Price exposure of a hedge: long value − short value. */
export function netExposureUsd(longUsd: number, shortUsd: number): number {
  return longUsd - shortUsd;
}

/** Hedge costs in basis points: perp taker fee to open and close, perp spread, spot round trip. */
export function spotPerpFeesBps(input: { perpTakerFeeBps: number; perpSpreadPercent: number; spotCostBps: number }): number {
  return 2 * input.perpTakerFeeBps + input.perpSpreadPercent * 100 + input.spotCostBps;
}

/** Price gap between two legs as a fraction of the long leg's price: (short − long) ÷ long. */
export function priceDifference(shortPrice: number, longPrice: number): number {
  return (shortPrice - longPrice) / longPrice;
}

/** Share of the largest value, clamped to 0…1 (for bar widths). Negative values get 0. */
export function shareOfMax(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.min(1, value / max);
}

/** Whole seconds between two timestamps in milliseconds, never negative. */
export function secondsSince(thenMs: number, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - thenMs) / 1000));
}

// ---------------------------------------------------------------------------
// Wallet balances

const LAMPORTS_PER_SOL = 1_000_000_000;

export function lamportsToSol(lamports: number): number {
  return lamports / LAMPORTS_PER_SOL;
}

/** Sums raw token amounts (integer strings, as the RPC returns them) exactly, then scales by decimals. */
export function sumTokenUnits(rawAmounts: readonly string[], decimals: number): number {
  const total = rawAmounts.reduce((sum, raw) => sum + BigInt(raw), BigInt(0));
  const scale = BigInt(10) ** BigInt(decimals);
  return Number(total / scale) + Number(total % scale) / Number(scale);
}

/** USD per token when `amountUsd` bought `rawUnits` (integer string) of a token with `decimals`; null if nothing was bought. */
export function tokenPriceUsd(amountUsd: number, rawUnits: string, decimals: number): number | null {
  const tokens = sumTokenUnits([rawUnits], decimals);
  return tokens > 0 ? amountUsd / tokens : null;
}

/** A token balance in dollars. */
export function valueUsd(amount: number, priceUsd: number): number {
  return amount * priceUsd;
}

// ---------------------------------------------------------------------------
// Formatting

const MINUS = "−";

/** 0.301 → "30.1%"; signed: "+30.1%", "−4.2%". */
export function formatPercent(
  fraction: number,
  { signed = false, decimals = 1 }: { signed?: boolean; decimals?: number } = {}
): string {
  const value = Math.abs(fraction * 100).toFixed(decimals);
  const isZero = Number(value) === 0;
  const sign = fraction < 0 && !isZero ? MINUS : signed && !isZero ? "+" : "";
  return `${sign}${value}%`;
}

/** 1.44 → "$1.44", 1000 → "$1,000", 10000.5 → "$10,000.50"; signed adds "+" or "−". */
export function formatUsd(value: number, { signed = false }: { signed?: boolean } = {}): string {
  const abs = Math.abs(value);
  const cents = Math.round(abs * 100) % 100 !== 0 || (abs > 0 && abs < 1);
  const body = abs.toLocaleString("en-US", {
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });
  const isZero = body === "0";
  const sign = value < 0 && !isZero ? MINUS : signed && !isZero ? "+" : "";
  return `${sign}$${body}`;
}

/** Whole number with thousands separators: 14 → "14". */
export function formatInteger(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** 36.4 → "36 points", 1 → "1 point". */
export function formatPoints(points: number): string {
  const n = Math.round(Math.abs(points));
  return `${n} ${n === 1 ? "point" : "points"}`;
}

/** Break-even in words: 0.4 → "under a day", 1 → "1 day", 3.04 → "3 days". */
export function formatDays(days: number): string {
  if (days < 1) return "under a day";
  const n = Math.round(days);
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/** Days with one decimal for tables: 2.986 → "3.0 days"; short: "3.0d". */
export function formatDecimalDays(days: number, { short = false }: { short?: boolean } = {}): string {
  const value = days.toFixed(1);
  if (short) return `${value}d`;
  return `${value} ${value === "1.0" ? "day" : "days"}`;
}

/** Token balance with two to `maxDecimals` decimals: 1.23456 (4) → "1.2346", 40 (2) → "40.00". */
export function formatTokenAmount(amount: number, maxDecimals: number): string {
  return amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: maxDecimals });
}

/** Token balance for tight spaces: two decimals, then compact from 10,000 (12,345.6 → "12.3k", 9,000,003 → "9M"). */
export function formatTokenAmountShort(amount: number): string {
  if (amount < 10_000) return formatTokenAmount(amount, 2);
  return amount.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 }).replace("K", "k");
}

/** 43 → "43.0 bps"; from 100 up, whole bps: 1834.2 → "1,834 bps". */
export function formatBps(bps: number): string {
  const digits = Math.abs(bps) >= 100 ? 0 : 1;
  return `${bps.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} bps`;
}

/** Open interest and volume: 950 → "$950", 18,000 → "$18k", 2,540,000 → "$2.5M". */
export function formatCompactUsd(value: number): string {
  const body = value.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: value >= 1e6 ? 1 : 0 });
  return `$${body.replace("K", "k")}`;
}

/** "12s", "3m", "2h": compact age for "updated … ago". */
export function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}
