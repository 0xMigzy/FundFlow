// Hourly funding for markets on venues without a history API in FundFlow
// (every venue but the Solana ones), recorded by the hourly cron from
// CoinGecko. One row per market keeps its last 168 hours, so grading reads one
// row per market instead of 168.
import type { Client } from "@libsql/client";

import { historyKey } from "@/lib/venues";

const HOUR = 3600;
/** Hours a row keeps: the 7 days grades look at. */
export const WEEK_HOURS = 168;
/** Statements per Turso batch. */
const BATCH = 400;
/** Rows not updated for this long belong to delisted markets. */
const STALE_SECONDS = 8 * 24 * HOUR;

/** A market's stored week: hourly rates (fractions) from `startHour`, null where an hour is missing. */
export type WeekRow = { startHour: number; rates: (number | null)[] };

/** The 168 hours ending at `currentHour`, oldest first; hours the row doesn't cover are null. */
export function alignWeek(row: WeekRow | null, currentHour: number): (number | null)[] {
  const start = currentHour - (WEEK_HOURS - 1) * HOUR;
  const week: (number | null)[] = Array(WEEK_HOURS).fill(null);
  if (!row) return week;
  row.rates.forEach((rate, i) => {
    const slot = (row.startHour + i * HOUR - start) / HOUR;
    if (Number.isInteger(slot) && slot >= 0 && slot < WEEK_HOURS) week[slot] = rate;
  });
  return week;
}

/** The row after recording `ratePerHour` for `currentHour` (a second run in the same hour replaces it). */
export function mergeHour(row: WeekRow | null, currentHour: number, ratePerHour: number): WeekRow {
  const week = alignWeek(row, currentHour);
  week[WEEK_HOURS - 1] = ratePerHour;
  const first = week.findIndex((r) => r !== null);
  return { startHour: currentHour - (WEEK_HOURS - 1 - first) * HOUR, rates: week.slice(first) };
}

export async function migrateFundingWeeks(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS funding_weeks (
    venue_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    start_hour INTEGER NOT NULL,
    rates TEXT NOT NULL,
    updated_hour INTEGER NOT NULL,
    PRIMARY KEY (venue_id, symbol)
  )`);
}

// Six significant digits keep the rows small without changing any APR shown.
const encode = (rates: readonly (number | null)[]) => JSON.stringify(rates.map((r) => (r === null ? null : Number(r.toPrecision(6)))));

function decode(json: string): (number | null)[] {
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed) ? parsed.map((r) => (typeof r === "number" ? r : null)) : [];
}

async function loadRows(db: Client): Promise<Map<string, WeekRow>> {
  const result = await db.execute("SELECT venue_id, symbol, start_hour, rates FROM funding_weeks");
  return new Map(
    result.rows.map((r) => [
      historyKey(String(r.venue_id), String(r.symbol)),
      { startHour: Number(r.start_hour), rates: decode(String(r.rates)) },
    ])
  );
}

/**
 * Records this hour's rate for each market, in batches, and drops markets not
 * seen for 8 days. Returns the number of markets written.
 */
export async function saveFundingHour(
  db: Client,
  currentHour: number,
  entries: readonly { venueId: string; symbol: string; ratePerHour: number }[]
): Promise<number> {
  await migrateFundingWeeks(db);
  const stored = await loadRows(db);
  const statements = entries.map((e) => {
    const row = mergeHour(stored.get(historyKey(e.venueId, e.symbol)) ?? null, currentHour, e.ratePerHour);
    return {
      sql: "INSERT OR REPLACE INTO funding_weeks (venue_id, symbol, start_hour, rates, updated_hour) VALUES (?, ?, ?, ?, ?)",
      args: [e.venueId, e.symbol, row.startHour, encode(row.rates), currentHour],
    };
  });
  for (let i = 0; i < statements.length; i += BATCH) await db.batch(statements.slice(i, i + BATCH), "write");
  await db.execute({ sql: "DELETE FROM funding_weeks WHERE updated_hour < ?", args: [currentHour - STALE_SECONDS] });
  return statements.length;
}

/** Every stored market's 168 hours ending at `currentHour`, keyed by historyKey. */
export async function loadFundingWeeks(db: Client, currentHour: number): Promise<Record<string, (number | null)[]>> {
  const rows = await loadRows(db);
  return Object.fromEntries([...rows].map(([key, row]) => [key, alignWeek(row, currentHour)]));
}
