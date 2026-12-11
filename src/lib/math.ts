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

/** True when funding changed direction: who pays whom is now the other way round. */
export function fundingFlipped(nowApr: number, thenApr: number): boolean {
  return (nowApr > 0 && thenApr < 0) || (nowApr < 0 && thenApr > 0);
}

/** Arithmetic mean; null for an empty list. */
export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Middle value (the mean of the two middle ones for an even count); null for an empty list. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** How many times the market median Phoenix pays (Phoenix APR ÷ median APR); null unless the median pays shorts. */
export function fundingRatio(apr: number, medianApr: number): number | null {
  return medianApr > 0 ? apr / medianApr : null;
}

/** Days of funding an entry basis is worth: |basis| ÷ (hourly rate × 24); null while funding doesn't pay. */
export function basisFundingDays(basis: number, hourlyRate: number): number | null {
  return hourlyRate > 0 ? Math.abs(basis) / (hourlyRate * HOURS_PER_DAY) : null;
}

/** `part` as a share of `whole` (0.01 = 1%); null without a positive whole. */
export function shareOf(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

/** The largest hedge, in whole dollars, that stays within `maxShare` of exit liquidity (1% of $2.1M → $21,000). */
export function exitLiquidityLimitUsd(liquidityUsd: number, maxShare: number): number {
  return Math.max(0, Math.floor(liquidityUsd * maxShare));
}

/**
 * Days (24-hour blocks, oldest first; the last may be shorter when a few hours
 * are missing) whose funding summed above zero: "funding paid 6 of 7 days".
 */
export function paidDays(hourlyRates: readonly number[]): { paid: number; days: number } {
  const days = Math.ceil(hourlyRates.length / HOURS_PER_DAY);
  let paid = 0;
  for (let d = 0; d < days; d++) {
    const sum = hourlyRates.slice(d * HOURS_PER_DAY, (d + 1) * HOURS_PER_DAY).reduce((s, r) => s + r, 0);
    if (sum > 0) paid++;
  }
  return { paid, days };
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

/** Hedge costs in basis points: perp taker fee to open and close, perp spread, spot round trip. */
export function spotPerpFeesBps(input: { perpTakerFeeBps: number; perpSpreadPercent: number; spotCostBps: number }): number {
  return 2 * input.perpTakerFeeBps + input.perpSpreadPercent * 100 + input.spotCostBps;
}

/** Price gap between two legs as a fraction of the long leg's price: (short − long) ÷ long. */
export function priceDifference(shortPrice: number, longPrice: number): number {
  return (shortPrice - longPrice) / longPrice;
}

/**
 * True when every non-zero rate (in percent) is a whole multiple of `stepPercent`,
 * judged on at least `minSample` non-zero rates: how a venue's rounding shows.
 */
export function isQuantised(ratesPercent: readonly number[], stepPercent: number, minSample = 10): boolean {
  const nonZero = ratesPercent.filter((r) => r !== 0);
  if (nonZero.length < minSample) return false;
  return nonZero.every((r) => Math.abs(r / stepPercent - Math.round(r / stepPercent)) < 1e-6);
}

/** Capital a standard hedge ties up: the spot buy plus USDC margin of the size ÷ leverage ($2,000 per $1,000 at 1×, $1,200 at 5×). */
export function standardCapitalUsd(amountUsd: number, leverage = 1): number {
  return amountUsd + amountUsd / leverage;
}

// ---------------------------------------------------------------------------
// Efficient hedge: the coin bought is Phoenix margin for the short

/** USDC top-up an efficient hedge adds for the margin token's haircut: spot × discount. */
export function haircutTopUpUsd(spotUsd: number, discountBps: number): number {
  return (spotUsd * discountBps) / BPS;
}

/** Capital an efficient hedge ties up: the spot (which is the margin) plus the USDC top-up at this leverage (efficientTopUpUsd). */
export function efficientCapitalUsd(spotUsd: number, discountBps: number, leverage = 1): number {
  return spotUsd + efficientTopUpUsd(spotUsd, discountBps, leverage);
}

/**
 * Short for an LST bought as margin, in base units of the perp: LST amount ×
 * LST/underlying exchange rate, to the nearest whole lot (a $10 JitoSOL hedge
 * is 0.1674 SOL: 0.17, not 0.16).
 */
export function lstShortBaseUnits(lstAmount: number, exchangeRate: number, lotDecimals: number): string {
  const lots = Math.round(lstAmount * exchangeRate * 10 ** lotDecimals);
  return (lots / 10 ** lotDecimals).toFixed(Math.max(0, lotDecimals));
}

/** Yearly staking yield from an LST's price ratio to its underlying now and `days` ago: (now ÷ then − 1) × 365 ÷ days. */
export function stakingYield(ratioNow: number, ratioThen: number, days: number): number | null {
  return ratioThen > 0 && days > 0 ? (ratioNow / ratioThen - 1) * (DAYS_PER_YEAR / days) : null;
}

/** Staking earned on `spotUsd` of an LST over `days` at a yearly yield. */
export function stakingOverDaysUsd(spotUsd: number, yearlyYield: number, days: number): number {
  return (spotUsd * yearlyYield * days) / DAYS_PER_YEAR;
}

/** What a hedge earns in a day: funding on the short plus staking on a staked margin token (null: none). */
export function dailyEarnedUsd(amountUsd: number, hourlyRate: number, stakingYield: number | null): number {
  return dailyFundingUsd(amountUsd, hourlyRate) + (stakingYield === null ? 0 : stakingOverDaysUsd(amountUsd, stakingYield, 1));
}

/** How far a margin token trades from its underlying: price ÷ (underlying × exchange rate) − 1 (rate 1 for wrapped tokens). */
export function pegGap(tokenUsd: number, underlyingUsd: number, exchangeRate = 1): number {
  return tokenUsd / (underlyingUsd * exchangeRate) - 1;
}

/** Units still free under a cap (never negative). */
export function capHeadroom(maxUnits: bigint, usedUnits: bigint): bigint {
  return maxUnits > usedUnits ? maxUnits - usedUnits : BigInt(0);
}

/**
 * Liquidation price of a short backed only by USDC, as when a margin token's
 * oracle goes stale and its credit drops to 0: C + q(P₀ − P) = m·q·P, so
 * P = (C + q·P₀) ÷ ((1 + m)·q), with m the maintenance margin fraction (2% on SOL).
 */
export function usdcOnlyLiquidationPriceUsd(input: { collateralUsd: number; shortUnits: number; entryPriceUsd: number; maintenanceFraction: number }): number | null {
  const { collateralUsd, shortUnits, entryPriceUsd, maintenanceFraction } = input;
  if (shortUnits <= 0) return null;
  return (collateralUsd + shortUnits * entryPriceUsd) / ((1 + maintenanceFraction) * shortUnits);
}

/**
 * Maintenance margin per dollar of position on a Phoenix market: the leverage
 * tier's initial margin (1 ÷ max leverage) × the maintenance share of it
 * (SOL: 1 ÷ 25 × 50% = 2%). Tiers in Phoenix's order, smallest first; null
 * past the last tier.
 */
export function maintenanceMarginFraction(
  tiers: readonly { maxLeverage: number; maxSizeBaseLots: number }[],
  sizeLots: number,
  maintenanceBps: number
): number | null {
  const tier = tiers.find((t) => sizeLots <= t.maxSizeBaseLots);
  return tier ? maintenanceBps / BPS / tier.maxLeverage : null;
}

/** Taker fee on a fill: units × price × fee rate. */
export function takerFeeUsd(units: number, priceUsd: number, takerFeeRate: number): number {
  return units * priceUsd * takerFeeRate;
}

/** What a liquid staking token earned in staking since it was bought: units × (rate now − rate then) × the underlying's price. */
export function stakingEarnedUsd(lstUnits: number, rateNow: number, rateThen: number, underlyingUsd: number): number {
  return lstUnits * (rateNow - rateThen) * underlyingUsd;
}

/** Spot round trip as bps of what went in: (spent − returned) ÷ spent. */
export function roundTripCostBps(spentUsd: number, returnedUsd: number): number {
  return usdAsBps(roundTripCostUsd(spentUsd, returnedUsd), spentUsd);
}

/**
 * Return on capital as a yearly rate: (funding + staking − fees over the hold)
 * ÷ capital × 365 ÷ hold days. Net APR divides by the hedge size; this divides
 * by everything the hedge ties up.
 */
export function returnOnCapital(input: { fundingUsd: number; stakingUsd: number; feesUsd: number; capitalUsd: number; holdDays: number }): number | null {
  if (input.capitalUsd <= 0 || input.holdDays <= 0) return null;
  return ((input.fundingUsd + input.stakingUsd - input.feesUsd) / input.capitalUsd) * (DAYS_PER_YEAR / input.holdDays);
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
// One-click hedge

/** Truncates a non-negative number to `decimals` places as a digit string without the point ("12.3456" at 2 → "1234"). */
function truncatedDigits(value: number, decimals: number): string {
  const [whole, fraction = ""] = value.toFixed(Math.min(decimals + 6, 100)).split(".");
  return whole + fraction.slice(0, decimals);
}

/** Dollars (or tokens) as raw units with `decimals`, rounded down. Via decimal strings: 0.57 × 10⁶ is 569,999.99… in floating point. */
export function usdToUnits(amount: number, decimals: number): bigint {
  return BigInt(truncatedDigits(amount, decimals));
}

const USDC_UNITS_DECIMALS = 6;

/** USDC a standard hedge of `amountUsd` per leg spends: the spot buy plus the margin deposited on Phoenix (size ÷ leverage). */
export function hedgeUsdcUnits(amountUsd: number, leverage = 1): bigint {
  return usdToUnits(amountUsd, USDC_UNITS_DECIMALS) + usdToUnits(amountUsd / leverage, USDC_UNITS_DECIMALS);
}

/**
 * The short's size in base units, rounded down to whole lots of 10^-lotDecimals
 * (negative decimals are lots of 10, 100… tokens); "0" when under one lot.
 */
export function baseUnitsForUsd(amountUsd: number, priceUsd: number, lotDecimals: number): string {
  const units = amountUsd / priceUsd;
  if (lotDecimals < 0) {
    const lot = 10n ** BigInt(-lotDecimals);
    return ((BigInt(truncatedDigits(units, 0)) / lot) * lot).toString();
  }
  const digits = truncatedDigits(units, lotDecimals);
  if (BigInt(digits) === 0n) return "0";
  if (lotDecimals === 0) return digits;
  const padded = digits.padStart(lotDecimals + 1, "0");
  return `${padded.slice(0, -lotDecimals)}.${padded.slice(-lotDecimals)}`;
}

/** One lot in base units: 10^-lotDecimals ("0.01", "1", "100"). */
export function lotSize(lotDecimals: number): string {
  return lotDecimals > 0 ? `0.${"1".padStart(lotDecimals, "0")}` : (10n ** BigInt(-lotDecimals)).toString();
}

/** Highest price a buy-back may fill at: `slippageBps` over the mark. */
export function buyPriceLimitUsd(markPriceUsd: number, slippageBps: number): number {
  return markPriceUsd * (1 + slippageBps / 10_000);
}

/**
 * USDC to withdraw when closing a short: its margin, plus the short's result if
 * bought back at the price limit, plus funding, minus the taker fee there. The
 * fill can only be better, so this never asks for more than the close frees.
 */
export function closeWithdrawUsd(input: {
  marginUsd: number;
  entryUsd: number;
  exitLimitUsd: number;
  size: number;
  fundingUsd: number;
  takerFeeRate: number;
}): number {
  const { marginUsd, entryUsd, exitLimitUsd, size, fundingUsd, takerFeeRate } = input;
  return Math.max(0, marginUsd + (entryUsd - exitLimitUsd) * size + fundingUsd - exitLimitUsd * size * takerFeeRate);
}

/** Lowest price a short (a sell) may fill at: `slippageBps` under the mark. */
export function sellPriceLimitUsd(markPriceUsd: number, slippageBps: number): number {
  return markPriceUsd * (1 - slippageBps / 10_000);
}

const LAMPORTS_PER_SIGNATURE = 5_000;
const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000;

/** Network fee in lamports: 5,000 per signature plus the priority fee (price × compute limit), rounded up. */
export function networkFeeLamports(input: {
  signatures: number;
  computeUnitPriceMicroLamports: number;
  computeUnitLimit: number;
}): number {
  const priority = Math.ceil((input.computeUnitPriceMicroLamports * input.computeUnitLimit) / MICRO_LAMPORTS_PER_LAMPORT);
  return LAMPORTS_PER_SIGNATURE * input.signatures + priority;
}

/** Solana's per-transaction compute maximum. */
export const MAX_COMPUTE_UNITS = 1_400_000;

/**
 * Compute limit for a transaction: 50% above what its simulation used, capped
 * at Solana's maximum. The first live hedge used 14% more on-chain than in simulation.
 */
export function computeUnitLimitFor(unitsConsumed: number): number {
  return Math.min(MAX_COMPUTE_UNITS, Math.ceil(unitsConsumed * 1.5));
}

/** Solana's cap on account data one transaction may load: 64 MiB. */
export const MAX_LOADED_ACCOUNTS_DATA_BYTES = 64 * 1024 * 1024;

/**
 * Loaded-account-data limit from a simulation: what it loaded plus 20%
 * (accounts barely change size between simulation and execution), capped at
 * Solana's maximum; the maximum when the RPC didn't report it.
 */
export function loadedAccountsDataLimitFor(simulatedBytes: number | null): number {
  if (simulatedBytes === null || simulatedBytes <= 0) return MAX_LOADED_ACCOUNTS_DATA_BYTES;
  return Math.min(MAX_LOADED_ACCOUNTS_DATA_BYTES, Math.ceil(simulatedBytes * 1.2));
}

/** Spot tokens the short doesn't cover (positive: long exposure left; negative: over-hedged). */
export function unhedgedUnits(spotUnits: number, shortUnits: number): number {
  return spotUnits - shortUnits;
}

/** How many raw units are missing to reach `need`; 0 when `have` covers it. */
export function shortfallUnits(have: bigint, need: bigint): bigint {
  return need > have ? need - have : 0n;
}

/** Raw token units as an exact decimal ("3997186" at 9 → "0.003997186"), grouped, trailing zeros dropped. */
export function formatUnits(raw: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = (raw / scale).toLocaleString("en-US");
  const fraction = (raw % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

// ---------------------------------------------------------------------------
// Portfolio

/** Days until funding pays back what's left of the fees: 0 once paid back, null while funding doesn't pay. */
export function remainingBreakEvenDays(input: { feesUsd: number; earnedUsd: number; dailyUsd: number }): number | null {
  const left = input.feesUsd - input.earnedUsd;
  if (left <= 0) return 0;
  return input.dailyUsd > 0 ? left / input.dailyUsd : null;
}

/** Return on capital as a yearly rate; null before a full day has passed (too short to annualise) or without capital. */
export function annualisedReturn(input: { pnlUsd: number; capitalUsd: number; days: number }): number | null {
  if (input.capitalUsd <= 0 || input.days < 1) return null;
  return (input.pnlUsd / input.capitalUsd) * (365 / input.days);
}

/** Seconds until the next hourly funding settlement. */
export function secondsToNextHour(nowSeconds: number): number {
  return 3_600 - (Math.floor(nowSeconds) % 3_600);
}

/** Hours from the first point's hour to the last's, and how many of them have a point: "12 of 46 hours recorded". */
export function hoursRecorded(times: readonly number[]): { recorded: number; total: number } {
  if (times.length === 0) return { recorded: 0, total: 0 };
  const hours = new Set(times.map((t) => Math.floor(t / 3_600)));
  return { recorded: hours.size, total: Math.max(...hours) - Math.min(...hours) + 1 };
}

/** One unbroken stretch of the equity chart: its line and area, or a dot when it is a single point. */
export type ChartSegment = { line: string; area: string; dot: readonly [number, number] | null };

/**
 * The equity chart in the design's 600 × 160 viewBox (the line spans y 150 →
 * 20), placed by time from the first point to the last. The line breaks
 * wherever consecutive points are more than an hour apart, so a missing hourly
 * snapshot shows as a gap and is never drawn over; a point alone between gaps
 * is a dot.
 */
export function chartSegments(points: readonly { takenAt: number; equityUsd: number }[]): ChartSegment[] {
  if (points.length === 0) return [];
  const values = points.map((p) => p.equityUsd);
  const lo = Math.min(...values);
  const span = Math.max(...values) - lo || 1;
  const t0 = points[0].takenAt;
  const duration = points.at(-1)!.takenAt - t0 || 1;
  const xy = (p: { takenAt: number; equityUsd: number }): [number, number] => [((p.takenAt - t0) / duration) * 600, 150 - ((p.equityUsd - lo) / span) * 130];
  const runs: { takenAt: number; equityUsd: number }[][] = [];
  points.forEach((p, i) => {
    if (i === 0 || p.takenAt - points[i - 1].takenAt > 3_600) runs.push([p]);
    else runs.at(-1)!.push(p);
  });
  return runs.map((run) => {
    const coords = run.map(xy);
    const line = "M" + coords.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L");
    const [x0] = coords[0];
    const [x1] = coords.at(-1)!;
    return {
      line,
      area: `${line} L${x1.toFixed(1)} 160 L${x0.toFixed(1)} 160 Z`,
      dot: coords.length === 1 ? ([Number(x0.toFixed(1)), Number(coords[0][1].toFixed(1))] as const) : null,
    };
  });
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
/** Dollars with two significant digits under $1 ("$0.0039"), cents from $1 up. */
export function formatUsdFine(value: number, { signed = false }: { signed?: boolean } = {}): string {
  const abs = Math.abs(value);
  if (abs === 0 || abs >= 1) return formatUsd(value, { signed });
  const decimals = Math.max(2, 1 - Math.floor(Math.log10(abs)));
  const sign = value < 0 ? MINUS : signed ? "+" : "";
  return `${sign}$${abs.toFixed(decimals)}`;
}

/** "9 Dec 2026, 14:17" in `timeZone` (the reader's own by default). */
export function formatDateTime(unixSeconds: number, timeZone?: string): string {
  return new Date(unixSeconds * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  });
}

/** Minutes, rounded up ("23m"). */
export function formatMinutes(seconds: number): string {
  return `${Math.ceil(seconds / 60)}m`;
}

export function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}

// ---------------------------------------------------------------------------
// Portfolio totals

/** Capital open hedges tie up: each one's spot cost plus the USDC put on Phoenix. */
export function hedgedCapitalUsd(hedges: readonly { spotCostUsd: number; marginUsd: number }[]): number {
  return hedges.reduce((sum, h) => sum + h.spotCostUsd + h.marginUsd, 0);
}

/** Return on capital so far, as a yearly rate; null before a full day has passed (too short to annualise). */
export function returnOnCapitalSoFar(input: { fundingUsd: number; stakingUsd: number; feesUsd: number; capitalUsd: number; holdDays: number }): number | null {
  return input.holdDays < 1 ? null : returnOnCapital(input);
}

/** A hedge's projected return; the yearly rates are fractions (0.05 = 5%). */
export type HedgeReturn = {
  /** Funding after fees, yearly, on the hedge size. */
  funding: number;
  /** Staking, yearly, on the margin token's value; 0 without staking. */
  staking: number;
  /** funding + staking. */
  netApr: number;
  /** (funding + staking − fees over the hold) ÷ capital, yearly; null without capital or hold. */
  returnOnCapital: number | null;
  /** Funding over the hold, before fees. */
  fundingUsd: number;
  /** Staking over the hold. */
  stakingUsd: number;
};

/**
 * Everything a hedge is projected to return over a `holdDays` hold, from one
 * place: funding after fees (yearly, on the hedge size), staking (yearly, on
 * the margin token's value, which is the hedge size; 0 without staking),
 * their sum as Net APR, and return on capital = (funding + staking − fees
 * over the hold) ÷ capital × 365 ÷ hold days. Every projected Net APR and
 * return on capital (standard and efficient) comes from here; the Portfolio
 * applies the same returnOnCapital to what was actually earned.
 */
export function hedgeReturn(input: {
  amountUsd: number;
  hourlyRate: number;
  stakingYield: number | null;
  feesUsd: number;
  capitalUsd: number;
  holdDays: number;
}): HedgeReturn {
  const { amountUsd, holdDays } = input;
  const fundingUsd = fundingOverDaysUsd(amountUsd, input.hourlyRate, holdDays);
  const stakingUsd = input.stakingYield === null ? 0 : stakingOverDaysUsd(amountUsd, input.stakingYield, holdDays);
  const funding = netApr(input);
  const staking = input.stakingYield ?? 0;
  return {
    funding,
    staking,
    netApr: funding + staking,
    returnOnCapital: returnOnCapital({ fundingUsd, stakingUsd, feesUsd: input.feesUsd, capitalUsd: input.capitalUsd, holdDays }),
    fundingUsd,
    stakingUsd,
  };
}

/** What a hedge nets over its hold: funding plus staking minus every fee to open and close. */
export function holdNetUsd(input: { fundingUsd: number; stakingUsd: number; feesUsd: number }): number {
  return input.fundingUsd + input.stakingUsd - input.feesUsd;
}

/** What a hedge row carries so any hold can be recomputed: every figure scales with the hedge size, so it's per $1 hedged. */
export type RowReturnInputs = {
  hourlyRate: number;
  /** All costs to open and close, in bps of the hedge size. */
  feesBps: number;
  /** Yearly staking on the margin token; null for USDC and tokens that don't stake. */
  stakingYield: number | null;
  /** Capital per $1 hedged at 1×: 2 with USDC margin, 1 + the haircut with a margin token. */
  capitalPerDollar: number;
  /** The margin token's haircut (efficient hedges); null or absent with USDC margin. */
  marginOption?: { discountBps: number } | null;
};

/** hedgeReturn for a row over a `holdDays` hold at `leverage`, per $1 hedged (fundingUsd, stakingUsd scale with the size). */
export function rowReturn(row: RowReturnInputs, holdDays: number, leverage = 1): HedgeReturn {
  const capitalUsd =
    leverage === 1 ? row.capitalPerDollar : row.marginOption ? efficientCapitalUsd(1, row.marginOption.discountBps, leverage) : standardCapitalUsd(1, leverage);
  return hedgeReturn({
    amountUsd: 1,
    hourlyRate: row.hourlyRate,
    stakingYield: row.stakingYield,
    feesUsd: bpsOfUsd(1, row.feesBps),
    capitalUsd,
    holdDays,
  });
}

/** USDC a standard hedge deposits on Phoenix as margin for the short: the size ÷ leverage, so capital is the spot plus this. */
export function usdcMarginUsd(amountUsd: number, leverage = 1): number {
  return standardCapitalUsd(amountUsd, leverage) - amountUsd;
}

// ---------------------------------------------------------------------------
// Leverage (1×–5×)

/** Highest leverage an efficient hedge reaches with no USDC top-up: 1 ÷ (1 − discount) (20% → 1.25×, 25% → 1.333×, 35% → 1.538×). */
export function efficientMaxLeverage(discountBps: number): number {
  return 1 / (1 - discountBps / BPS);
}

/** USDC an efficient hedge adds so the margin reaches size ÷ leverage: max(0, size ÷ leverage − size × (1 − discount)). 1× = the full haircut. */
export function efficientTopUpUsd(amountUsd: number, discountBps: number, leverage = 1): number {
  return Math.max(0, amountUsd / leverage - amountUsd * (1 - discountBps / BPS));
}

/** A Phoenix market's live leverage limits: its top tier, maintenance as a share of the position, and tiers by position size in dollars. */
export type LeverageLimits = {
  maxLeverage: number;
  maintenanceFraction: number;
  /** Smallest positions first; `upToNotionalUsd` null for the last tier (no upper bound). */
  tiers: { upToNotionalUsd: number | null; maxLeverage: number }[];
};

/** FundFlow's own ceiling on any hedge's leverage. */
export const MAX_HEDGE_LEVERAGE = 5;

/**
 * Phoenix's leverage tiers (sizes in base lots) in dollars at `markPriceUsd`;
 * maintenance = the smallest tier's initial margin × Phoenix's maintenance
 * share (SOL: 1 ÷ 25 × 50% = 2%). Null without tiers or a maintenance share.
 */
export function leverageLimitsFrom(input: {
  tiers: readonly { maxLeverage: number; maxSizeBaseLots: number }[];
  maintenanceBps: number | null;
  lotDecimals: number;
  markPriceUsd: number;
}): LeverageLimits | null {
  const { tiers, maintenanceBps, lotDecimals, markPriceUsd } = input;
  if (tiers.length === 0 || maintenanceBps === null || markPriceUsd <= 0) return null;
  return {
    maxLeverage: tiers[0].maxLeverage,
    maintenanceFraction: maintenanceBps / BPS / tiers[0].maxLeverage,
    tiers: tiers.map((t, i) => ({
      upToNotionalUsd: i === tiers.length - 1 ? null : (t.maxSizeBaseLots / 10 ** lotDecimals) * markPriceUsd,
      maxLeverage: t.maxLeverage,
    })),
  };
}

/** The leverage a hedge of `notionalUsd` may use: min(5×, the market's tier for that size). */
export function maxLeverageAt(limits: LeverageLimits, notionalUsd: number): number {
  const tier = limits.tiers.find((t) => t.upToNotionalUsd === null || notionalUsd <= t.upToNotionalUsd) ?? limits.tiers[limits.tiers.length - 1];
  return Math.min(MAX_HEDGE_LEVERAGE, tier?.maxLeverage ?? 0);
}

/**
 * Price at which the short is liquidated, per $1 of short opened at `entryPriceUsd`
 * (q = 1 ÷ P₀), equity = maintenance × q × P:
 * - USDC margin C = 1 ÷ L: C + q(P₀ − P) = m·q·P → P = P₀(1 + 1/L) ÷ (1 + m).
 * - A margin token (sized so its value is q·P, which rises with the price)
 *   counts at (1 − d) plus top-up T: T + (1 − d)qP + q(P₀ − P) = m·q·P →
 *   P = P₀(1 + T) ÷ (d + m). The exchange rate cancels: the short is sized by it.
 * Fees and funding aren't counted. Null when the price never liquidates it.
 */
export function liquidationPriceUsd(input: {
  margin: "usdc" | { discountBps: number; exchangeRate: number };
  entryPriceUsd: number;
  leverage: number;
  maintenanceFraction: number;
}): number {
  const { margin, entryPriceUsd, leverage, maintenanceFraction } = input;
  if (margin === "usdc") return (entryPriceUsd * (1 + 1 / leverage)) / (1 + maintenanceFraction);
  return (entryPriceUsd * (1 + efficientTopUpUsd(1, margin.discountBps, leverage))) / (margin.discountBps / BPS + maintenanceFraction);
}

/** How far the price must rise to the liquidation price, as a fraction of the entry (0.18 = 18%). */
export function liquidationRise(liquidationPriceUsd: number, entryPriceUsd: number): number {
  return liquidationPriceUsd / entryPriceUsd - 1;
}

/** Leverage for display: at most 2 decimals, trailing zeros trimmed (1 → "1×", 1.3333 → "1.33×"). */
export function formatLeverage(x: number): string {
  return `${Number(x.toFixed(2))}×`;
}

// ---------------------------------------------------------------------------
// Portfolio: an open hedge's leverage

/**
 * An open hedge's leverage, read from its position: the short's notional at
 * entry ÷ the margin the hedge put up on Phoenix: its USDC plus, for an
 * efficient hedge, the margin token at Phoenix's haircut value. An efficient
 * hedge with the full haircut topped up is 1×. Null without margin.
 */
export function positionLeverage(input: {
  notionalUsd: number;
  usdcMarginUsd: number;
  token: { valueUsd: number; discountBps: number } | null;
}): number | null {
  const tokenMarginUsd = input.token ? input.token.valueUsd * (1 - input.token.discountBps / BPS) : 0;
  const marginUsd = input.usdcMarginUsd + tokenMarginUsd;
  return marginUsd > 0 ? input.notionalUsd / marginUsd : null;
}

/**
 * Net dollars a day for every $1,000 of total capital a hedge ties up (both
 * legs plus margin): its yearly net return on capital (rowReturn's
 * returnOnCapital, fees included) spread over 365 days, so the daily figure and
 * "Earns/yr" always agree.
 */
export function perThousandPerDayUsd(returnOnCapital: number): number {
  return (returnOnCapital * 1_000) / 365;
}

/**
 * Fees in dollars to open and close a hedge funded with $1,000 of total
 * capital: its size per leg is $1,000 ÷ capital per $1 hedged, and the fees are
 * the row's real fee rate (feesBps) on that size.
 */
export function feesPerThousandDepositedUsd(feesBps: number, capitalPerDollar: number): number {
  return bpsOfUsd(1_000 / capitalPerDollar, feesBps);
}
