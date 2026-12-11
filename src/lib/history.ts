// Hourly funding history per market, cached in Turso (table funding_history).
// Phoenix, Pacifica, BULK and Backpack publish it; the hourly cron tops it up from their
// APIs. Sources: src/lib/venues.ts.
import type { Client } from "@libsql/client";
import { z } from "zod";

import { fundingAprFromHourlyRate, hourlyRateFromPercent, mean } from "@/lib/math";
import { historyKey, historySymbol, type VenueId } from "@/lib/venues";

const HOUR = 3600;
/** The window grades look at: 7 days of hours. */
export const HISTORY_HOURS = 168;
/** Hours that must be present in that window; a few may be missing, none are filled in. */
export const HISTORY_MIN_HOURS = 160;
const DAY = 24 * HOUR;
const RETENTION_SECONDS = 8 * DAY;
/** Days the funding history chart shows, today (UTC, so far) included. */
export const CHART_DAYS = 30;

export type HistoryPoint = { hour: number; ratePerHour: number };

const toHour = (unixSeconds: number) => Math.floor(unixSeconds / HOUR) * HOUR;

// ---------------------------------------------------------------------------
// Venue responses

const phoenixSchema = z.object({
  rates: z.array(z.object({ timestamp: z.union([z.number(), z.string()]), fundingRatePercentage: z.string() })),
});

/** Phoenix: percent per settlement, spread over the market's funding interval; timestamps in unix seconds (or ISO, as documented). */
export function parsePhoenixRates(json: unknown, intervalHours: number): HistoryPoint[] {
  return phoenixSchema.parse(json).rates.map((r) => ({
    hour: toHour(typeof r.timestamp === "number" ? r.timestamp : Date.parse(r.timestamp) / 1000),
    ratePerHour: hourlyRateFromPercent(Number(r.fundingRatePercentage), intervalHours),
  }));
}

const pacificaSchema = z.object({
  success: z.literal(true),
  data: z.array(z.object({ funding_rate: z.string(), created_at: z.number() })),
});

/**
 * Pacifica: funding_rate is the rate settled at created_at (ms), a fraction per
 * hour; positive = longs pay shorts. One request covers the week (limit ≤ 4000).
 */
export function parsePacificaRates(json: unknown): HistoryPoint[] {
  return pacificaSchema.parse(json).data.map((r) => ({
    hour: toHour(r.created_at / 1000),
    ratePerHour: Number(r.funding_rate),
  }));
}

const bulkSchema = z.object({
  rates: z.array(z.object({ observedAt: z.string(), fundingRate: z.number() })),
  nextAfter: z.string().nullable(),
});

/** BULK: fraction per hour; RFC 3339 timestamps. */
export function parseBulkRates(json: unknown): HistoryPoint[] {
  return bulkSchema.parse(json).rates.map((r) => ({
    hour: toHour(Date.parse(r.observedAt) / 1000),
    ratePerHour: r.fundingRate,
  }));
}

const backpackSchema = z.array(z.object({ fundingRate: z.string(), intervalEndTimestamp: z.string() }));

/**
 * Backpack: fraction per hour, newest first; timestamps are UTC without a "Z".
 * The first row is the hour still in progress, so rows ending after `nowSeconds` are dropped.
 */
export function parseBackpackRates(json: unknown, nowSeconds: number): HistoryPoint[] {
  return backpackSchema
    .parse(json)
    .map((r) => ({ end: Date.parse(r.intervalEndTimestamp.endsWith("Z") ? r.intervalEndTimestamp : `${r.intervalEndTimestamp}Z`) / 1000, rate: Number(r.fundingRate) }))
    .filter((r) => Number.isFinite(r.end) && r.end <= nowSeconds)
    .map((r) => ({ hour: toHour(r.end), ratePerHour: r.rate }));
}

/** A venue answered with an error status; `retryAfterSeconds` from its Retry-After header. */
export class HistoryHttpError extends Error {
  constructor(
    venueId: string,
    readonly status: number,
    readonly retryAfterSeconds: number | null
  ) {
    super(`${venueId} history returned ${status}`);
  }
}

/** Funding history for one market since `sinceHour` (unix seconds), straight from the venue. */
export async function fetchVenueHistory(
  venueId: VenueId,
  coingeckoSymbol: string,
  sinceHour: number,
  intervalHours: number
): Promise<HistoryPoint[]> {
  const symbol = historySymbol(venueId, coingeckoSymbol);
  const get = async (url: string) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const retryAfter = Number(res.headers.get("retry-after"));
      throw new HistoryHttpError(venueId, res.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null);
    }
    return res.json();
  };
  const hoursWanted = Math.ceil((Date.now() / 1000 - sinceHour) / HOUR) + 2;
  switch (venueId) {
    case "phoenix":
      return parsePhoenixRates(
        await get(`https://perp-api.phoenix.trade/v1/funding/${encodeURIComponent(symbol)}/rates?startTime=${sinceHour * 1000}`),
        intervalHours
      );
    case "pacifica":
      return parsePacificaRates(
        await get(`https://api.pacifica.fi/api/v1/funding_rate/history?symbol=${encodeURIComponent(symbol)}&limit=${Math.min(4000, hoursWanted)}`)
      );
    case "bulk":
      return parseBulkRates(
        await get(
          `https://portfolio-api.bulk.trade/v1/markets/${encodeURIComponent(symbol)}/funding-rates?from=${new Date(sinceHour * 1000).toISOString()}&limit=1000`
        )
      );
    case "backpack-futures":
      return parseBackpackRates(
        await get(`https://api.backpack.exchange/api/v1/fundingRates?symbol=${encodeURIComponent(symbol)}&limit=${Math.min(1000, hoursWanted + 1)}`),
        Date.now() / 1000
      );
    default:
      throw new Error(`${venueId} has no funding history API in FundFlow`);
  }
}

// ---------------------------------------------------------------------------
// Window

/**
 * Rates for the 168 hours up to and including `currentHour`, oldest first, or
 * null until history reaches back 7 days with at least HISTORY_MIN_HOURS hours.
 * Missing hours are left out, never filled in.
 */
export function weekFrom(points: readonly HistoryPoint[], currentHour: number): number[] | null {
  const start = currentHour - (HISTORY_HOURS - 1) * HOUR;
  const inWindow = new Map<number, number>();
  for (const p of points) if (p.hour >= start && p.hour <= currentHour) inWindow.set(p.hour, p.ratePerHour);
  if (inWindow.size < HISTORY_MIN_HOURS || !inWindow.has(start)) return null;
  return [...inWindow.entries()].sort((a, b) => a[0] - b[0]).map(([, rate]) => rate);
}

/** A market's mean hourly funding over the 7-day window and the days of hours behind it (hours present ÷ 24, at most 7). */
export type FundingAverage = { hourlyRate: number; days: number };

/**
 * The mean of the stored hourly rates in the 168 hours up to and including
 * `currentHour`, however few there are (a market under 7 days old averages
 * what exists); null with none. Missing hours are left out, never filled in.
 */
export function fundingAverage(points: readonly HistoryPoint[], currentHour: number): FundingAverage | null {
  const start = currentHour - (HISTORY_HOURS - 1) * HOUR;
  const inWindow = new Map<number, number>();
  for (const p of points) if (p.hour >= start && p.hour <= currentHour) inWindow.set(p.hour, p.ratePerHour);
  const hourlyRate = mean([...inWindow.values()]);
  return hourlyRate === null ? null : { hourlyRate, days: inWindow.size / 24 };
}

/** One UTC day of the funding chart: "2026-12-01" and that day's mean hourly rate as a yearly rate; null for a day without data. */
export type FundingDay = { date: string; apr: number | null };

/** GET /api/funding-history's body. */
export type FundingHistory = {
  symbol: string;
  /** CHART_DAYS UTC days, oldest first, ending today. */
  days: FundingDay[];
  /** Mean of the days with data; null with none. */
  averageApr: number | null;
  /** Share (0–1) of the days with data whose funding paid shorts; null with none. */
  positiveShare: number | null;
  daysWithData: number;
  from: string;
  to: string;
};

/** The first hour of the chart window ending on `nowSeconds`'s UTC day: midnight UTC CHART_DAYS − 1 days earlier. */
export function chartStartSeconds(nowSeconds: number): number {
  return Math.floor(nowSeconds / DAY) * DAY - (CHART_DAYS - 1) * DAY;
}

/**
 * The CHART_DAYS UTC days ending on `nowSeconds`'s day, each the yearly rate of
 * the mean of that day's observed hourly rates (today's so far), null for a
 * day with none, with their summary. Points outside the window are ignored.
 */
export function dailyFunding(symbol: string, points: readonly HistoryPoint[], nowSeconds: number): FundingHistory {
  const start = chartStartSeconds(nowSeconds);
  const hours = new Map<number, number>();
  for (const p of points) if (p.hour >= start && p.hour < start + CHART_DAYS * DAY) hours.set(p.hour, p.ratePerHour);
  const byDay: number[][] = Array.from({ length: CHART_DAYS }, () => []);
  for (const [hour, rate] of hours) byDay[Math.floor((hour - start) / DAY)].push(rate);
  const days = byDay.map((rates, i) => {
    const hourly = mean(rates);
    return { date: new Date((start + i * DAY) * 1000).toISOString().slice(0, 10), apr: hourly === null ? null : fundingAprFromHourlyRate(hourly) };
  });
  const aprs = days.flatMap((d) => (d.apr === null ? [] : [d.apr]));
  return {
    symbol,
    days,
    averageApr: mean(aprs),
    positiveShare: mean(aprs.map((apr) => (apr > 0 ? 1 : 0))),
    daysWithData: aprs.length,
    from: days[0].date,
    to: days[CHART_DAYS - 1].date,
  };
}

/** The 168 hours up to and including `currentHour`, oldest first, null for each hour with no stored point. */
export function hourlySlots(points: readonly HistoryPoint[], currentHour: number): (number | null)[] {
  const start = currentHour - (HISTORY_HOURS - 1) * HOUR;
  const slots: (number | null)[] = Array.from({ length: HISTORY_HOURS }, () => null);
  for (const p of points) {
    const i = (p.hour - start) / HOUR;
    if (Number.isInteger(i) && i >= 0 && i < HISTORY_HOURS) slots[i] = p.ratePerHour;
  }
  return slots;
}

// ---------------------------------------------------------------------------
// Store

export async function migrateHistory(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS funding_history (
    venue_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    hour INTEGER NOT NULL,
    rate_per_hour REAL NOT NULL,
    PRIMARY KEY (venue_id, symbol, hour)
  )`);
}

/** Stores points (a repeated hour replaces the stored one) and drops history older than 8 days. */
export async function saveHistory(db: Client, venueId: string, symbol: string, points: readonly HistoryPoint[]): Promise<void> {
  const newest = Math.max(...points.map((p) => p.hour), 0);
  await db.batch(
    [
      ...points.map((p) => ({
        sql: "INSERT OR REPLACE INTO funding_history (venue_id, symbol, hour, rate_per_hour) VALUES (?, ?, ?, ?)",
        args: [venueId, symbol, p.hour, p.ratePerHour],
      })),
      { sql: "DELETE FROM funding_history WHERE hour < ?", args: [newest - RETENTION_SECONDS] },
    ],
    "write"
  );
}

/** Newest stored hour per market, keyed by historyKey. */
export async function latestHours(db: Client): Promise<Record<string, number>> {
  const rows = await db.execute("SELECT venue_id, symbol, MAX(hour) AS hour FROM funding_history GROUP BY venue_id, symbol");
  return Object.fromEntries(rows.rows.map((r) => [historyKey(String(r.venue_id), String(r.symbol)), Number(r.hour)]));
}

async function loadPoints(db: Client, currentHour: number): Promise<Map<string, HistoryPoint[]>> {
  const rows = await db.execute({
    sql: "SELECT venue_id, symbol, hour, rate_per_hour FROM funding_history WHERE hour > ? ORDER BY hour",
    args: [currentHour - HISTORY_HOURS * HOUR],
  });
  const points = new Map<string, HistoryPoint[]>();
  for (const r of rows.rows) {
    const key = historyKey(String(r.venue_id), String(r.symbol));
    const list = points.get(key) ?? [];
    list.push({ hour: Number(r.hour), ratePerHour: Number(r.rate_per_hour) });
    points.set(key, list);
  }
  return points;
}

/** Every stored market's last 7 days (see weekFrom) and its mean hourly funding over them (see fundingAverage), keyed by historyKey. */
export async function loadWeekStats(
  db: Client,
  currentHour: number
): Promise<{ weeks: Record<string, number[] | null>; averages: Record<string, FundingAverage> }> {
  const points = await loadPoints(db, currentHour);
  const weeks: Record<string, number[] | null> = {};
  const averages: Record<string, FundingAverage> = {};
  for (const [key, list] of points) {
    weeks[key] = weekFrom(list, currentHour);
    const average = fundingAverage(list, currentHour);
    if (average) averages[key] = average;
  }
  return { weeks, averages };
}

/** Every stored market's 168 hours ending at `currentHour`, hour-aligned (see hourlySlots), keyed by historyKey. */
export async function loadHourlyWeeks(db: Client, currentHour: number): Promise<Record<string, (number | null)[]>> {
  const points = await loadPoints(db, currentHour);
  return Object.fromEntries([...points].map(([key, list]) => [key, hourlySlots(list, currentHour)]));
}

/** Each stored market's point nearest `hour` (unix seconds) within ± `toleranceSeconds`, keyed by historyKey. */
export async function pointsNearHour(db: Client, hour: number, toleranceSeconds: number): Promise<Record<string, HistoryPoint>> {
  const rows = await db.execute({
    sql: "SELECT venue_id, symbol, hour, rate_per_hour FROM funding_history WHERE hour BETWEEN ? AND ?",
    args: [hour - toleranceSeconds, hour + toleranceSeconds],
  });
  const nearest: Record<string, HistoryPoint> = {};
  for (const r of rows.rows) {
    const key = historyKey(String(r.venue_id), String(r.symbol));
    const point = { hour: Number(r.hour), ratePerHour: Number(r.rate_per_hour) };
    const best = nearest[key];
    if (!best || Math.abs(point.hour - hour) < Math.abs(best.hour - hour)) nearest[key] = point;
  }
  return nearest;
}
