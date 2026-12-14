import { isAddress } from "@solana/kit";

import { getDb } from "@/lib/db";
import { loadPortfolio } from "@/lib/portfolio-data";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";

// GET /api/portfolio?wallet=… → the wallet's open hedges paired with its
// Phoenix account, its closed positions, totals (unrealised and realised),
// history and equity series (src/lib/portfolio.ts).

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "portfolio");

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
    return Response.json(await loadPortfolio(db, wallet, Math.floor(Date.now() / 1000)), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("Portfolio unavailable:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Phoenix or Jupiter isn't answering right now" }, { status: 502 });
  }
}
