// Hedges opened through FundFlow, in Turso (table trades). A row is saved only
// for a signature the RPC returns as a Phoenix transaction, signed by its wallet.
import type { Client } from "@libsql/client";
import { z } from "zod";

const PHOENIX_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";

export type TradeStatus = "confirmed" | "failed";
export type Trade = {
  signature: string;
  wallet: string;
  venueId: string;
  symbol: string;
  sizeUsd: number;
  status: TradeStatus;
  createdAt: number;
};

export async function migrateTrades(db: Client): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS trades (
    signature TEXT PRIMARY KEY,
    wallet TEXT NOT NULL,
    venue_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    size_usd REAL NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  await db.execute("CREATE INDEX IF NOT EXISTS trades_wallet ON trades (wallet, created_at)");
}

// getTransaction with encoding "json"; v0 messages list their inline keys first, the fee payer at 0.
const transactionSchema = z.object({
  blockTime: z.number().nullable(),
  meta: z.object({ err: z.unknown() }),
  transaction: z.object({
    signatures: z.array(z.string()).min(1),
    message: z.object({ accountKeys: z.array(z.string()).min(1) }),
  }),
});

/** The landed transaction behind a signature, if it's a Phoenix transaction: who signed it and whether it succeeded. */
export function tradeFromTransaction(
  json: unknown
): { signature: string; wallet: string; status: TradeStatus; blockTime: number | null } | null {
  const parsed = transactionSchema.safeParse(json);
  if (!parsed.success) return null;
  const { transaction, meta, blockTime } = parsed.data;
  if (!transaction.message.accountKeys.includes(PHOENIX_PROGRAM)) return null;
  return {
    signature: transaction.signatures[0],
    wallet: transaction.message.accountKeys[0],
    status: meta.err === null || meta.err === undefined ? "confirmed" : "failed",
    blockTime,
  };
}

/** Saves a hedge once per signature; a repeat keeps the first row. `createdAt` in unix seconds. */
export async function saveTrade(
  db: Client,
  trade: Omit<Trade, "createdAt"> & { blockTime?: number | null },
  createdAt: number
): Promise<void> {
  await db.execute({
    sql: `INSERT OR IGNORE INTO trades (signature, wallet, venue_id, symbol, size_usd, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [trade.signature, trade.wallet, trade.venueId, trade.symbol, trade.sizeUsd, trade.status, createdAt],
  });
}

export async function loadTrades(db: Client, wallet: string): Promise<Trade[]> {
  const rows = await db.execute({
    sql: "SELECT signature, wallet, venue_id, symbol, size_usd, status, created_at FROM trades WHERE wallet = ? ORDER BY created_at DESC",
    args: [wallet],
  });
  return rows.rows.map((r) => ({
    signature: String(r.signature),
    wallet: String(r.wallet),
    venueId: String(r.venue_id),
    symbol: String(r.symbol),
    sizeUsd: Number(r.size_usd),
    status: String(r.status) === "failed" ? "failed" : "confirmed",
    createdAt: Number(r.created_at),
  }));
}
