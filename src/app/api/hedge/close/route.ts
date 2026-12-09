import { isAddress } from "@solana/kit";
import { z } from "zod";

import { getDb } from "@/lib/db";
import { buildHedgeClose, type HedgeCloseBuild } from "@/lib/hedge-close";
import { serverCloseDeps } from "@/lib/hedge-deps";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { PlainError } from "@/lib/solana-rpc";

// POST /api/hedge/close { wallet, symbol } → the unsigned transaction that
// unwinds both legs of the wallet's one-click hedges on that market, after the
// same checks as opening, or the plain reason it can't be signed.

const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge-close");
const bodySchema = z.object({ wallet: z.string().refine(isAddress), symbol: z.string().min(1).max(32) });

const json = (body: HedgeCloseBuild | { error: string }, status = 200) =>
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
  if (!parsed.success || !isAddress(parsed.data.wallet)) return json({ error: "Expected { wallet, symbol }" }, 400);
  const db = getDb();
  if (!db) return json({ ok: false, kind: "unavailable", message: "FundFlow's records aren't configured." }, 503);
  try {
    return json(await buildHedgeClose({ wallet: parsed.data.wallet, symbol: parsed.data.symbol.toUpperCase() }, serverCloseDeps(db)));
  } catch (error) {
    if (error instanceof PlainError) return json({ ok: false, kind: "unavailable", message: error.message });
    console.error("Hedge close build failed:", error instanceof Error ? error.message : error);
    return json({ ok: false, kind: "unavailable", message: "Couldn't build the close right now. Try again in a moment." }, 502);
  }
}
