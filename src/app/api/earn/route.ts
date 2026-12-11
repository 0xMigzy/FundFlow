import { connection } from "next/server";

import { getEarnData } from "@/lib/market-data";

// GET /api/earn → Earn's rows for its background refresh:
// { fetchedAt, rows, efficientRows, freshness } (src/lib/earn-view.ts EarnData),
// `freshness` holding when each source behind the rows last updated (ms). Never
// cached by the browser or CDN; the server's "use cache" functions behind
// getEarnData are what limit calls to CoinGecko, Jupiter and Phoenix (market
// data every 30 seconds, staking every 15 minutes, stored data every 5).
// 502 { error } when the market data fails.

const NO_STORE = { "cache-control": "no-store" };

export async function GET() {
  await connection();
  try {
    return Response.json(await getEarnData(), { headers: NO_STORE });
  } catch (error) {
    console.error("Earn data unavailable:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Market data isn't available right now." }, { status: 502, headers: NO_STORE });
  }
}
