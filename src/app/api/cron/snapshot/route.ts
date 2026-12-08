import { timingSafeEqual } from "node:crypto";

import { fetchSolanaPerpTickers } from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import { hourBucket, migrate, recordSnapshot } from "@/lib/snapshot-store";

// Called by the external cron, ideally once an hour:
//   GET /api/cron/snapshot  with  Authorization: Bearer <CRON_SECRET>
// Stores the current funding rate of every Solana venue perp in Turso.

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(request: Request) {
  if (!authorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  if (!db) return Response.json({ error: "Turso is not configured" }, { status: 503 });

  let tickers;
  try {
    tickers = await fetchSolanaPerpTickers();
  } catch (error) {
    console.error("Snapshot: CoinGecko request failed:", error);
    return Response.json({ error: "CoinGecko request failed" }, { status: 502 });
  }

  const takenAt = hourBucket(Date.now());
  await migrate(db);
  await recordSnapshot(
    db,
    takenAt,
    tickers.map((t) => ({ venueId: t.venueId, symbol: t.symbol, fundingRatePercent: t.fundingRatePercent }))
  );
  return Response.json({ takenAt, recorded: tickers.length });
}
