import { isAddress } from "@solana/kit";

import { getDb } from "@/lib/db";
import { serverHedgeDeps } from "@/lib/hedge-deps";
import { sumTokenUnits } from "@/lib/math";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { USDC_DECIMALS } from "@/lib/wallet";

// GET /api/phoenix/collateral?wallet=… → { idleMarginUsd }: USDC on the
// wallet's Phoenix account beyond what its open hedges reserve (portfolio.ts
// idleMarginUnits, the figure a new hedge's deposit is reduced by); 0 without
// a Phoenix account, null when Phoenix doesn't report it. Two reads (Phoenix's
// trader state and FundFlow's records), against /api/portfolio's dozen.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "phoenix-collateral");

export async function GET(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  }
  const wallet = new URL(request.url).searchParams.get("wallet") ?? "";
  if (!isAddress(wallet)) return Response.json({ error: "Expected ?wallet=<address>" }, { status: 400 });
  const db = getDb();
  if (!db) return Response.json({ error: "FundFlow's records aren't configured" }, { status: 503 });
  try {
    const units = await serverHedgeDeps(db).idleMarginUnits(wallet);
    return Response.json(
      { idleMarginUsd: units === null ? null : sumTokenUnits([units.toString()], USDC_DECIMALS) },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("Phoenix collateral unavailable:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Phoenix isn't answering right now" }, { status: 502 });
  }
}
