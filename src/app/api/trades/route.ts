import { z } from "zod";

import { getDb } from "@/lib/db";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { rpcCall } from "@/lib/solana-rpc";
import { migrateTrades, saveTrade, tradeFromTransaction } from "@/lib/trades";

// POST /api/trades { signature, symbol, sizeUsd } after a one-click hedge
// confirms. The row is saved only for a signature the RPC returns as a landed
// Phoenix transaction; its wallet is the transaction's signer, not the request's.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "trades");

const bodySchema = z.object({
  signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/),
  symbol: z.string().min(1).max(32),
  sizeUsd: z.number().positive().max(10_000_000),
});

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Expected { signature, symbol, sizeUsd }" }, { status: 400 });
  const db = getDb();
  if (!db) return Response.json({ error: "Turso is not configured" }, { status: 503 });

  try {
    const transaction = await rpcCall(
      "getTransaction",
      [parsed.data.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
      z.unknown()
    );
    const trade = tradeFromTransaction(transaction);
    if (!trade) return Response.json({ saved: false, error: "Not a landed Phoenix transaction" }, { status: 404 });
    await migrateTrades(db);
    await saveTrade(
      db,
      { signature: trade.signature, wallet: trade.wallet, status: trade.status, venueId: "phoenix", symbol: parsed.data.symbol, sizeUsd: parsed.data.sizeUsd },
      trade.blockTime ?? Math.floor(Date.now() / 1000)
    );
    return Response.json({ saved: true, status: trade.status });
  } catch (error) {
    console.error("Saving trade failed:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Couldn't save the trade" }, { status: 502 });
  }
}
