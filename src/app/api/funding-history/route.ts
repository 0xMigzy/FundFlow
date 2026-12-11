import { getFundingHistory } from "@/lib/market-data";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";

// GET /api/funding-history?symbol=SOL → a Phoenix market's last 30 UTC days of
// funding (src/lib/history.ts FundingHistory): each day the yearly rate of
// that day's mean hourly rate, null for a day Phoenix has no data for, with
// the days' average, the share that paid shorts and the range. From Phoenix's
// own funding history, cached 10 minutes on the server.
// 400 for a symbol FundFlow doesn't list on Phoenix, 429 when rate limited,
// 502 when Phoenix or the market data fails.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "funding-history");

const BAD_SYMBOL = { error: "Expected ?symbol=<a Phoenix market FundFlow lists>" };

export async function GET(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  }
  const symbol = new URL(request.url).searchParams.get("symbol") ?? "";
  if (!symbol) return Response.json(BAD_SYMBOL, { status: 400 });
  try {
    const history = await getFundingHistory(symbol);
    if (!history) return Response.json(BAD_SYMBOL, { status: 400 });
    return Response.json(history, { headers: { "cache-control": "public, max-age=60" } });
  } catch (error) {
    console.error("Funding history unavailable:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Phoenix's funding history isn't available right now." }, { status: 502 });
  }
}
