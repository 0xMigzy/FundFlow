import { timingSafeEqual } from "node:crypto";
import { after } from "next/server";

import { fetchPhoenixPerpTickers, getBenchmarkTickers } from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import { withFundingIntervals } from "@/lib/funding-intervals";
import { buildMarketData } from "@/lib/market-data";
import { snapshotPortfolios } from "@/lib/portfolio-data";
import { recordOtherVenueHour, refreshFundingIntervals, refreshHistory, refreshSpotQuotes } from "@/lib/refresh";
import { fetchPhoenixFunding, withPhoenixFunding } from "@/lib/phoenix-funding";
import { hourBucket, migrate, recordSnapshot } from "@/lib/snapshot-store";

// Called by the hourly GitHub workflow (.github/workflows/snapshot.yml):
//   GET /api/cron/snapshot  with  Authorization: Bearer <CRON_SECRET>
// Reads every per-market funding interval (18 venues), stores every Phoenix
// perp's rate (from Phoenix's own API), tops up their 7 days of funding
// history, records this hour's rate of every other venue's market on an asset
// Phoenix lists (the market median's inputs), then (after responding) records
// the equity of wallets with open hedges and quotes a batch of Phoenix
// markets' spot legs on Jupiter.
// Runs in fra1 (vercel.json): Binance and Bybit refuse US requests.
export const maxDuration = 300;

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
  let other;
  try {
    [tickers, other] = await Promise.all([fetchPhoenixPerpTickers(), getBenchmarkTickers()]);
  } catch (error) {
    console.error("Snapshot: CoinGecko request failed:", error);
    return Response.json({ error: "CoinGecko request failed" }, { status: 502 });
  }

  const takenAt = hourBucket(Date.now());
  const [intervals, live] = await Promise.all([refreshFundingIntervals(db, Date.now() / 1000), fetchPhoenixFunding()]);
  const markets = withPhoenixFunding(withFundingIntervals(tickers, intervals), live);
  await migrate(db);
  await recordSnapshot(
    db,
    takenAt,
    markets.map((t) => ({
      venueId: t.venueId,
      symbol: t.symbol,
      fundingRatePercent: t.fundingRatePercent,
      fundingIntervalHours: t.fundingIntervalHours,
    }))
  );
  const history = await refreshHistory(db, markets, Date.now() / 1000);
  const data = await buildMarketData(markets, Date.now());
  let otherRecorded = 0;
  try {
    otherRecorded = await recordOtherVenueHour(db, data, other.tickers, intervals, Date.now() / 1000);
  } catch (error) {
    console.error("Snapshot: other venues' hour not recorded:", error);
  }

  after(async () => {
    try {
      console.log(`Snapshot: ${await snapshotPortfolios(db, Date.now() / 1000)} portfolio snapshots stored`);
    } catch (error) {
      console.error("Snapshot: portfolio snapshots failed:", error);
    }
    try {
      const quoted = await refreshSpotQuotes(db, data, Date.now() / 1000);
      console.log(`Snapshot: ${quoted} spot quotes stored`);
    } catch (error) {
      console.error("Snapshot: spot quotes failed:", error);
    }
  });

  return Response.json({
    takenAt,
    recorded: markets.length,
    withoutInterval: tickers.length - markets.length,
    otherVenueMarkets: otherRecorded,
    intervalVenues: intervals.venues.size,
    historyFailed: history.failed,
    historySkipped: history.skipped,
  });
}
