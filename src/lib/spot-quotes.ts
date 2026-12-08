// Live Jupiter round-trip quotes for the spot leg, cached in Turso (table
// spot_quotes). Jupiter allows only a few quotes a second, so the hourly cron
// quotes a batch per run instead of every page load.
import type { Client } from "@libsql/client";

import { roundTripCostUsd, usdAsBps } from "@/lib/math";

/** A quote older than this is requoted before ones that are fresher. */
export const SPOT_QUOTE_MAX_AGE_SECONDS = 6 * 3600;

export type SpotQuote = { costBps: number; quotedAt: number };

export async function migrateSpotQuotes(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS spot_quotes (
    asset_key TEXT PRIMARY KEY,
    amount_usd REAL NOT NULL,
    returned_usd REAL NOT NULL,
    quoted_at INTEGER NOT NULL
  )`);
}

export async function saveSpotQuote(
  db: Client,
  q: { assetKey: string; amountUsd: number; returnedUsd: number; quotedAt: number }
): Promise<void> {
  await db.execute({
    sql: "INSERT OR REPLACE INTO spot_quotes (asset_key, amount_usd, returned_usd, quoted_at) VALUES (?, ?, ?, ?)",
    args: [q.assetKey, q.amountUsd, q.returnedUsd, q.quotedAt],
  });
}

/** Latest round-trip cost per asset key, in basis points of the amount quoted. */
export async function loadSpotQuotes(db: Client): Promise<Record<string, SpotQuote>> {
  const rows = await db.execute("SELECT asset_key, amount_usd, returned_usd, quoted_at FROM spot_quotes");
  return Object.fromEntries(
    rows.rows.map((r) => {
      const amount = Number(r.amount_usd);
      return [
        String(r.asset_key),
        { costBps: usdAsBps(roundTripCostUsd(amount, Number(r.returned_usd)), amount), quotedAt: Number(r.quoted_at) },
      ];
    })
  );
}

/** Assets to quote this run: never quoted first, then oldest, at most `limit`. */
export function quoteQueue(
  assetKeys: readonly string[],
  quotedAt: Record<string, number>,
  now: number,
  limit: number
): string[] {
  const age = (key: string) => (key in quotedAt ? now - quotedAt[key] : Infinity);
  return [...new Set(assetKeys)].sort((a, b) => age(b) - age(a)).slice(0, limit);
}
