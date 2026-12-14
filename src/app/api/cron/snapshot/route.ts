import { timingSafeEqual } from "node:crypto";
import type { Client } from "@libsql/client";
import { after } from "next/server";

import { fetchSolanaPerpTickers, getOtherPerpTickers } from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import { withFundingIntervals } from "@/lib/funding-intervals";
import { buildMarketData } from "@/lib/market-data";
import { snapshotPortfolios } from "@/lib/portfolio-data";
import { recordOtherVenueHour, refreshFundingIntervals, refreshHistory, refreshSpotQuotes } from "@/lib/refresh";
import { hourBucket, hourCompleted, markHourCompleted, migrate, recordCronCall, recordSnapshot, type CronCall } from "@/lib/snapshot-store";
import { fetchSolanaFunding, withVenueFunding } from "@/lib/solana-funding";

// Called hourly by cron-job.org, and at minutes 17 and 41 by the GitHub workflow as a
// backup (.github/workflows/snapshot.yml):
//   GET /api/cron/snapshot  with  Authorization: Bearer <CRON_SECRET>
// Once a run has completed an hour, later calls in that hour return
// { skipped: true } without calling any API. Otherwise it answers 202
// { takenAt, started: true } at once and does the work after responding
// (next/server after(), up to maxDuration): the run takes 1–2 minutes, longer
// than cron-job.org waits for an answer (30 s), and a scheduler that keeps
// timing out stops calling. Every write is keyed by the hour, so two runs
// racing in the same hour still store each hour once.
// Reads every per-market funding interval (18 venues), stores every Solana
// venue perp's rate (from the venues' own APIs), tops up their 7 days of
// funding history, records this hour's rate of every other venue's market on
// a coin Phoenix lists, marks the hour completed, then records the equity of
// wallets with open hedges and quotes a batch of Phoenix markets' spot legs on
// Jupiter (Earn drops a market whose quote is over 6 hours old).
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
  const caller = request.headers.get("user-agent") ?? "unknown";
  if (!authorized(request)) {
    // Never the header's value: only whether one came, so a scheduler sending none or a wrong scheme shows in the logs.
    const auth = request.headers.get("authorization");
    console.warn("Snapshot: unauthorized call", JSON.stringify({ caller, authorization: auth === null ? "missing" : auth.startsWith("Bearer ") ? "wrong token" : "not Bearer" }));
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getDb();
  if (!db) return Response.json({ error: "Turso is not configured" }, { status: 503 });

  const hour = hourBucket(Date.now());
  const log = (outcome: CronCall["outcome"], detail: string | null = null) =>
    recordCronCall(db, { calledAt: Math.floor(Date.now() / 1000), hour, caller, outcome, detail }).catch((error) =>
      console.error("Snapshot: call not logged:", error instanceof Error ? error.message : error)
    );
  if (await hourCompleted(db, hour)) {
    await log("skipped");
    return Response.json({ takenAt: hour, skipped: true });
  }

  await log("started");
  after(async () => {
    try {
      const summary = await snapshot(db, hour);
      console.log("Snapshot:", JSON.stringify(summary));
      await log("completed", JSON.stringify(summary));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("Snapshot failed:", message);
      await log("failed", message);
    }
  });
  return Response.json({ takenAt: hour, started: true }, { status: 202 });
}

/** The hour's run: rates, history, other venues, then portfolio equity and spot quotes. Throws when CoinGecko fails. */
async function snapshot(db: Client, takenAt: number) {
  const [tickers, other] = await Promise.all([fetchSolanaPerpTickers(), getOtherPerpTickers()]);
  const [intervals, live] = await Promise.all([refreshFundingIntervals(db, Date.now() / 1000), fetchSolanaFunding()]);
  const markets = withVenueFunding(withFundingIntervals(tickers, intervals), live.rates);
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
  const data = await buildMarketData(markets, Date.now(), live);
  let otherRecorded: number | null = null;
  try {
    otherRecorded = await recordOtherVenueHour(db, data, other.tickers, intervals, Date.now() / 1000);
  } catch (error) {
    console.error("Snapshot: other venues' hour not recorded:", error);
  }
  // A run that missed the other venues' hour leaves it for the backup call to retry.
  if (otherRecorded !== null) await markHourCompleted(db, takenAt, Math.floor(Date.now() / 1000));

  let portfolios: number | null = null;
  try {
    portfolios = await snapshotPortfolios(db, Date.now() / 1000);
  } catch (error) {
    console.error("Snapshot: portfolio snapshots failed:", error);
  }
  let quoted: number | null = null;
  try {
    quoted = await refreshSpotQuotes(db, data, Date.now() / 1000);
  } catch (error) {
    console.error("Snapshot: spot quotes failed:", error);
  }

  return {
    takenAt,
    recorded: markets.length,
    withoutInterval: tickers.length - markets.length,
    otherVenueMarkets: otherRecorded ?? 0,
    intervalVenues: intervals.venues.size,
    historyFailed: history.failed,
    historySkipped: history.skipped,
    portfolios,
    quoted,
  };
}
