// Jupiter round-trip quotes for the spot leg of Phoenix hedges, cached in Turso
// (table spot_quotes). Jupiter allows only a few quotes a second, so the hourly
// cron quotes a batch per run instead of every page load. Each quote records the
// token mint it was made for, the executable spot price, Phoenix's perp price at
// the same moment and whether Jupiter verifies the token, so the scanner can
// check the spot token really is the perp's asset.
import type { Client } from "@libsql/client";

import { roundTripCostUsd, usdAsBps } from "@/lib/math";

/** Quotes older than this no longer count, and are requoted first. */
export const SPOT_QUOTE_MAX_AGE_SECONDS = 6 * 3600;

export type SpotQuote = {
  costBps: number;
  quotedAt: number;
  /** Solana mint the quote was made for; null for quotes stored before mints were recorded. */
  mint: string | null;
  /** USD per token from the quote's buy leg. */
  spotPriceUsd: number | null;
  /** Phoenix's perp price when the quote was made. */
  perpPriceUsd: number | null;
  /** Jupiter lists the mint as verified and not suspicious. */
  verified: boolean;
};

const ADDED_COLUMNS = [
  ["mint", "TEXT"],
  ["spot_price_usd", "REAL"],
  ["perp_price_usd", "REAL"],
  ["verified", "INTEGER NOT NULL DEFAULT 0"],
] as const;

export async function migrateSpotQuotes(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS spot_quotes (
    asset_key TEXT PRIMARY KEY,
    amount_usd REAL NOT NULL,
    returned_usd REAL NOT NULL,
    quoted_at INTEGER NOT NULL
  )`);
  const existing = new Set((await db.execute("PRAGMA table_info(spot_quotes)")).rows.map((r) => String(r.name)));
  for (const [name, type] of ADDED_COLUMNS) {
    if (!existing.has(name)) await db.execute(`ALTER TABLE spot_quotes ADD COLUMN ${name} ${type}`);
  }
}

export async function saveSpotQuote(
  db: Client,
  q: {
    assetKey: string;
    mint: string;
    amountUsd: number;
    returnedUsd: number;
    spotPriceUsd: number;
    perpPriceUsd: number;
    verified: boolean;
    quotedAt: number;
  }
): Promise<void> {
  await db.execute({
    sql: `INSERT OR REPLACE INTO spot_quotes
          (asset_key, amount_usd, returned_usd, quoted_at, mint, spot_price_usd, perp_price_usd, verified)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [q.assetKey, q.amountUsd, q.returnedUsd, q.quotedAt, q.mint, q.spotPriceUsd, q.perpPriceUsd, q.verified ? 1 : 0],
  });
}

const numberOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Latest quote per asset key, with its round-trip cost in basis points of the amount quoted. */
export async function loadSpotQuotes(db: Client): Promise<Record<string, SpotQuote>> {
  const rows = await db.execute(
    "SELECT asset_key, amount_usd, returned_usd, quoted_at, mint, spot_price_usd, perp_price_usd, verified FROM spot_quotes"
  );
  return Object.fromEntries(
    rows.rows.map((r) => {
      const amount = Number(r.amount_usd);
      const quote: SpotQuote = {
        costBps: usdAsBps(roundTripCostUsd(amount, Number(r.returned_usd)), amount),
        quotedAt: Number(r.quoted_at),
        mint: r.mint === null ? null : String(r.mint),
        spotPriceUsd: numberOrNull(r.spot_price_usd),
        perpPriceUsd: numberOrNull(r.perp_price_usd),
        verified: Number(r.verified) === 1,
      };
      return [String(r.asset_key), quote];
    })
  );
}

/**
 * Assets to quote this run, at most `limit`: never quoted (or quoted for a mint
 * the coin no longer uses) first, then the oldest.
 */
export function quoteQueue(
  wanted: readonly { assetKey: string; mint: string }[],
  stored: Record<string, { quotedAt: number; mint: string | null }>,
  now: number,
  limit: number
): string[] {
  const mintOf = new Map(wanted.map((w) => [w.assetKey, w.mint]));
  const age = (key: string) => {
    const s = stored[key];
    return s && s.mint === mintOf.get(key) ? now - s.quotedAt : Infinity;
  };
  return [...mintOf.keys()].sort((a, b) => age(b) - age(a)).slice(0, limit);
}
