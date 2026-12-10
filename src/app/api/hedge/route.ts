import { isAddress } from "@solana/kit";
import { z } from "zod";

import { getDb } from "@/lib/db";
import { buildEfficientHedge } from "@/lib/efficient-hedge";
import { buildHedge, type HedgeBuild } from "@/lib/hedge";
import { serverEfficientHedgeDeps, serverHedgeDeps } from "@/lib/hedge-deps";
import { loadHedges, migrateHedges } from "@/lib/hedge-records";
import { getMarketData, getSpotRows } from "@/lib/market-data";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { PlainError } from "@/lib/solana-rpc";

// POST /api/hedge { wallet, symbol, amountUsd, margin? } → the unsigned
// one-click hedge after every check, or the plain reason it can't be signed.
// margin "usdc" (the default): Jupiter spot buy + Phoenix USDC deposit and
// short. A margin token ("JitoSOL", behind NEXT_PUBLIC_EFFICIENT_HEDGE): the
// efficient hedge, whose spot is Phoenix margin (src/lib/efficient-hedge.ts).
// Nothing is signed or sent here.

const MAX_AMOUNT_USD = 10_000_000;
const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge");

const bodySchema = z.object({
  wallet: z.string().refine(isAddress),
  symbol: z.string().min(1).max(32),
  amountUsd: z.number().positive().max(MAX_AMOUNT_USD),
  margin: z.string().min(1).max(16).default("usdc"),
});

const json = (body: HedgeBuild | { error: string }, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds), "cache-control": "no-store" } }
    );
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Expected { wallet, symbol, amountUsd, margin? }" }, 400);
  const { wallet, symbol, amountUsd, margin } = parsed.data;
  if (!isAddress(wallet)) return json({ error: "Expected { wallet, symbol, amountUsd, margin? }" }, 400);

  try {
    // Only hedges the scanner lists: a Phoenix market whose spot token passed the Jupiter checks.
    const [{ rows }, { spotMints }] = await Promise.all([getSpotRows(), getMarketData()]);
    const row = rows.find((r) => r.symbol === symbol);
    const mint = row ? spotMints[row.asset.key] : undefined;
    if (!row || !mint) return json({ ok: false, kind: "unavailable", message: "This hedge isn't available right now." });

    // One kind of hedge per market, so closing knows what it unwinds.
    const db = getDb();
    if (db) {
      await migrateHedges(db);
      const other = (await loadHedges(db, wallet)).open.find((h) => h.symbol === symbol.toUpperCase() && h.margin !== margin);
      if (other) {
        const kind = other.margin === "usdc" ? "USDC margin" : `${other.margin} as margin`;
        return json({ ok: false, kind: "unavailable", message: `Close your ${symbol} hedge with ${kind} first: a market holds one kind of hedge at a time.` });
      }
    }

    return json(
      margin === "usdc"
        ? await buildHedge({ wallet, symbol, mint, amountUsd }, serverHedgeDeps())
        : await buildEfficientHedge({ wallet, symbol, amountUsd, margin }, serverEfficientHedgeDeps())
    );
  } catch (error) {
    if (error instanceof PlainError) return json({ ok: false, kind: "unavailable", message: error.message });
    console.error("Hedge build failed:", error instanceof Error ? error.message : error);
    return json({ ok: false, kind: "unavailable", message: "Couldn't build the hedge right now. Try again in a moment." }, 502);
  }
}
