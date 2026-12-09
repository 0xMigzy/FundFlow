import { isAddress } from "@solana/kit";
import { z } from "zod";

import { buildHedge, type HedgeBuild } from "@/lib/hedge";
import { serverHedgeDeps } from "@/lib/hedge-deps";
import { getMarketData, getSpotRows } from "@/lib/market-data";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { PlainError } from "@/lib/solana-rpc";

// POST /api/hedge { wallet, symbol, amountUsd } → the unsigned one-click hedge
// (Jupiter spot buy + Phoenix deposit and short) after every check, or the
// plain reason it can't be signed. Nothing is signed or sent here.

const MAX_AMOUNT_USD = 10_000_000;
const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge");

const bodySchema = z.object({
  wallet: z.string().refine(isAddress),
  symbol: z.string().min(1).max(32),
  amountUsd: z.number().positive().max(MAX_AMOUNT_USD),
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
  if (!parsed.success) return json({ error: "Expected { wallet, symbol, amountUsd }" }, 400);
  const { wallet, symbol, amountUsd } = parsed.data;
  if (!isAddress(wallet)) return json({ error: "Expected { wallet, symbol, amountUsd }" }, 400);

  try {
    // Only hedges the scanner lists: a Phoenix market whose spot token passed the Jupiter checks.
    const [{ rows }, { spotMints }] = await Promise.all([getSpotRows(), getMarketData()]);
    const row = rows.find((r) => r.symbol === symbol);
    const mint = row ? spotMints[row.asset.key] : undefined;
    if (!row || !mint) return json({ ok: false, kind: "unavailable", message: "This hedge isn't available right now." });

    return json(await buildHedge({ wallet, symbol, mint, amountUsd }, serverHedgeDeps()));
  } catch (error) {
    if (error instanceof PlainError) return json({ ok: false, kind: "unavailable", message: error.message });
    console.error("Hedge build failed:", error instanceof Error ? error.message : error);
    return json({ ok: false, kind: "unavailable", message: "Couldn't build the hedge right now. Try again in a moment." }, 502);
  }
}
