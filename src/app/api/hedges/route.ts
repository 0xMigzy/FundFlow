import { z } from "zod";

import { getDb } from "@/lib/db";
import { UnrecordableError } from "@/lib/hedge-records";
import { RECORD_STEPS, recordHedgeStep } from "@/lib/hedge-recording";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { PlainError } from "@/lib/solana-rpc";

// POST /api/hedges { signature, step, symbol, leverage? } once a hedge
// transaction confirms (step "open", "close" or "withdraw"). Everything
// recorded comes from the chain and Phoenix's record of the fill; the body
// only says what it did and on which market (and, for an open, the leverage
// the short was built at: that wallet's own bookkeeping of the margin it
// reserves). The same signature recorded twice changes nothing. 202 { status: "pending" } while
// either doesn't show the transaction yet; 200 { state }; 4xx/502 { error }.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "hedges");
const bodySchema = z.object({
  signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/),
  step: z.enum(RECORD_STEPS),
  symbol: z.string().regex(/^[A-Z0-9]{1,20}$/),
  leverage: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
});

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Expected { signature, step, symbol, leverage? }" }, { status: 400 });
  const db = getDb();
  if (!db) return Response.json({ error: "Turso is not configured" }, { status: 503 });
  const { leverage, ...body } = parsed.data;
  try {
    const state = await recordHedgeStep(db, { ...body, leverage: body.step === "open" ? (leverage ?? null) : null });
    return state === "pending" ? Response.json({ status: "pending" }, { status: 202 }) : Response.json({ state });
  } catch (error) {
    if (error instanceof PlainError || error instanceof UnrecordableError) return Response.json({ error: error.message }, { status: 422 });
    console.error("Recording hedge failed:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Couldn't record the hedge" }, { status: 502 });
  }
}
