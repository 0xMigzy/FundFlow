import { getSpotBuyQuote } from "@/lib/market-data";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";

// GET /api/quote?symbol=SOL&amountUsd=1000 → what that much USDC buys of the
// market's spot token on Jupiter now, without a wallet (src/lib/market-data.ts
// SpotBuyQuote): { priceImpactPct (a fraction), tokensOut (raw units),
// decimals, quotedAt (ms) }. The amount is rounded to whole dollars and each
// quote cached 20 seconds on the server.
// 400 for a symbol FundFlow doesn't list on Phoenix with a Solana spot token
// or an amount outside $1–$1,000,000, 429 when rate limited, 502 when Jupiter
// or the market data fails.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "quote");

const MAX_AMOUNT_USD = 1_000_000;

export async function GET(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  }
  const params = new URL(request.url).searchParams;
  const symbol = params.get("symbol") ?? "";
  const amountUsd = Math.round(Number(params.get("amountUsd") ?? NaN));
  if (!(amountUsd >= 1 && amountUsd <= MAX_AMOUNT_USD)) {
    return Response.json({ error: "Expected ?amountUsd= between 1 and 1,000,000" }, { status: 400 });
  }
  const badSymbol = Response.json({ error: "Expected ?symbol=<a Phoenix market FundFlow lists with a Solana spot token>" }, { status: 400 });
  if (!symbol) return badSymbol;
  try {
    const quote = await getSpotBuyQuote(symbol, amountUsd);
    return quote ? Response.json(quote, { headers: { "cache-control": "no-store" } }) : badSymbol;
  } catch (error) {
    console.error("Jupiter quote unavailable:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Jupiter isn't quoting right now." }, { status: 502 });
  }
}
