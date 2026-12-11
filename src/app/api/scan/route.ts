import { connection } from "next/server";

import { getScanWire } from "@/lib/scan-data";

// GET /api/scan → Scan's data for its background refresh: every tracked venue
// and every asset a supported venue lists, with its legs and routes, packed
// (src/lib/scan-routes.ts ScanWire; the page unpacks it with decodeScanData).
// Never cached by the browser or CDN; the server's "use cache" functions
// behind getScanWire are what limit calls to CoinGecko and the venues (Solana
// venues every 30 seconds, other venues' CoinGecko rates every 10 minutes,
// stored history every 5). 502 { error } when the market data fails.

const NO_STORE = { "cache-control": "no-store" };

export async function GET() {
  await connection();
  try {
    return Response.json(await getScanWire(), { headers: NO_STORE });
  } catch (error) {
    console.error("Scan data unavailable:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Market data isn't available right now." }, { status: 502, headers: NO_STORE });
  }
}
