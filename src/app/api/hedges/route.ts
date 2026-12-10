import { z } from "zod";

import { getDb } from "@/lib/db";
import { recordHedge } from "@/lib/hedge-recording";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { PlainError } from "@/lib/solana-rpc";

// POST /api/hedges { signature } once a one-click open or close confirms.
// Everything recorded comes from the chain and Phoenix's record of the fill,
// not from the request. 202 while either doesn't show the transaction yet.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "hedges");
const bodySchema = z.object({ signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/) });

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Expected { signature }" }, { status: 400 });
  const db = getDb();
  if (!db) return Response.json({ error: "Turso is not configured" }, { status: 503 });
  try {
    const result = await recordHedge(db, parsed.data.signature);
    return Response.json({ result }, { status: result === "pending" ? 202 : 200 });
  } catch (error) {
    if (error instanceof PlainError) return Response.json({ error: error.message }, { status: 422 });
    console.error("Recording hedge failed:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Couldn't record the hedge" }, { status: 502 });
  }
}
