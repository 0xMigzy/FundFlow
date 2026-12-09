import { isAddress, type Address } from "@solana/kit";
import { cacheLife } from "next/cache";

import { fetchTraderActivated } from "@/lib/phoenix-sdk";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";

// GET /api/phoenix/trader?wallet=… → { activated }: whether Phoenix lets this
// wallet deposit and open positions, which the one-click hedge needs.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "phoenix-trader");

async function activated(wallet: Address): Promise<boolean> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 60, expire: 300 });
  return fetchTraderActivated(wallet);
}

export async function GET(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  }
  const wallet = new URL(request.url).searchParams.get("wallet") ?? "";
  if (!isAddress(wallet)) return Response.json({ error: "Expected ?wallet=<address>" }, { status: 400 });
  try {
    return Response.json({ activated: await activated(wallet) }, { headers: { "cache-control": "private, max-age=30" } });
  } catch (error) {
    console.error("Phoenix trader state unavailable:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Phoenix isn't answering right now" }, { status: 502 });
  }
}
