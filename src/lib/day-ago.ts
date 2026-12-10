// What each market paid about a day ago, for Biggest moves and the Funding
// flipped flag. The Solana venues' own funding history (stored hour by hour
// from Phoenix, BULK and Backpack) comes first: it has every hour whether or
// not FundFlow's snapshot ran. A market without it falls back to the stored
// snapshot nearest 24 hours ago, but only one 20–28 hours old, and says how
// old; without either, the market has no comparison and is left out.
import type { Client } from "@libsql/client";

import { pointsNearHour, type HistoryPoint } from "@/lib/history";
import { snapshotNear, type Snapshot } from "@/lib/snapshot-store";

const HOUR = 3600;
const DAY = 24 * HOUR;
/** A venue's point may sit an hour either side of exactly 24 hours ago. */
const VENUE_TOLERANCE_SECONDS = HOUR;
/** Snapshots this many hours old stand in for markets without venue history. */
export const SNAPSHOT_MIN_AGE_HOURS = 20;
export const SNAPSHOT_MAX_AGE_HOURS = 28;

/** A market's hourly rate (fraction) about a day ago, how many hours ago that was, and where it came from. */
export type DayAgo = { hourlyRate: number; hoursAgo: number; source: "venue" | "snapshot" };

/** Per market (venue|symbol): the venue's own point when there is one, else the snapshot's rate if it is 20–28 hours old. */
export function dayAgoRates(input: { nowSeconds: number; venue: Record<string, HistoryPoint>; snapshot: Snapshot | null }): Record<string, DayAgo> {
  const currentHour = Math.floor(input.nowSeconds / HOUR) * HOUR;
  const out: Record<string, DayAgo> = {};
  const snapshotHours = input.snapshot ? Math.round((input.nowSeconds - input.snapshot.takenAt) / HOUR) : null;
  if (input.snapshot && snapshotHours !== null && snapshotHours >= SNAPSHOT_MIN_AGE_HOURS && snapshotHours <= SNAPSHOT_MAX_AGE_HOURS) {
    for (const [key, hourlyRate] of Object.entries(input.snapshot.hourlyRates)) {
      out[key] = { hourlyRate, hoursAgo: snapshotHours, source: "snapshot" };
    }
  }
  for (const [key, point] of Object.entries(input.venue)) {
    out[key] = { hourlyRate: point.ratePerHour, hoursAgo: Math.round((currentHour - point.hour) / HOUR), source: "venue" };
  }
  return out;
}

/** dayAgoRates from Turso: venue history around 24 hours ago, and the snapshot nearest it within 4 hours. */
export async function loadDayAgo(db: Client, nowSeconds: number): Promise<Record<string, DayAgo>> {
  const currentHour = Math.floor(nowSeconds / HOUR) * HOUR;
  const [venue, snapshot] = await Promise.all([
    pointsNearHour(db, currentHour - DAY, VENUE_TOLERANCE_SECONDS).catch(missingTable({})),
    snapshotNear(db, nowSeconds - DAY, (SNAPSHOT_MAX_AGE_HOURS - 24) * HOUR).catch(missingTable(null)),
  ]);
  return dayAgoRates({ nowSeconds, venue, snapshot });
}

/** Tables only exist once the cron has run. */
function missingTable<T>(empty: T) {
  return (error: unknown): T => {
    if (error instanceof Error && error.message.includes("no such table")) return empty;
    throw error;
  };
}
