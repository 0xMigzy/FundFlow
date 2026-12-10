import "server-only";

import { cacheLife } from "next/cache";

import { getCategoryCoins } from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import {
  biggestMoves,
  howItWorksFigures,
  summarizeCategories,
  summarizeVenues,
  toSpotPerpPick,
  type CategoryDef,
  type CategorySummary,
  type HowItWorksFigures,
  type Market,
  type Move,
  type SpotPerpPick,
  type VenueSummary,
} from "@/lib/discover-model";
import type { FailedCheck, Grade } from "@/lib/grades";
import { getMarketData, getPairData, getSpotRows } from "@/lib/market-data";
import { bestPairs, bestStakedRow, topPair, topSpotRow, type PairRow, type SpotRow } from "@/lib/scanner-model";
import { snapshotNear, type Snapshot } from "@/lib/snapshot-store";
import { historyKey } from "@/lib/venues";

// CoinGecko categories shown under "Where funding is highest".
const COIN_CATEGORIES = [
  { name: "Meme", id: "meme-token" },
  { name: "DeFi", id: "decentralized-finance-defi" },
  { name: "AI", id: "artificial-intelligence" },
  { name: "Layer 1", id: "layer-1" },
  { name: "Gaming", id: "gaming" },
  { name: "Layer 2", id: "layer-2" },
];

export type SpotPickGrade = { grade: Grade | null; status: "graded" | "building"; failed: FailedCheck[]; summary: string };

export type DiscoverData = {
  fetchedAt: number;
  markets: Market[];
  venues: VenueSummary[];
  /** Spot + perp's first coin that pays after fees. */
  spotPerp: SpotPerpPick | null;
  spotPerpGrade: SpotPickGrade | null;
  /** No Phoenix market has a spot token that passed the Jupiter checks yet, so no fees can be worked out. */
  spotRowsEmpty: boolean;
  /** Perp + perp's first pair. */
  perpPerp: PairRow | null;
  /** Spot + perp's first TradFi market that pays after fees. */
  tradfi: SpotRow | null;
  /** The staked hedge (a liquid staking token as margin) with the best return on capital, among those that pay after fees. */
  bestStaked: SpotRow | null;
  categories: CategorySummary[];
  how: HowItWorksFigures | null;
};

/** Everything Discover shows except the 24h moves. Refreshed every 2 minutes; throws when CoinGecko fails. */
export async function getDiscoverData(): Promise<DiscoverData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });

  const [{ fetchedAt, markets, logos }, spot, categoryCoins, pairs] = await Promise.all([
    getMarketData(),
    getSpotRows(),
    Promise.allSettled(COIN_CATEGORIES.map((c) => getCategoryCoins(c.id))),
    getPairData().catch((error: unknown) => {
      console.error("Perp + perp pick unavailable:", error);
      return null;
    }),
  ]);

  const categoryDefs: CategoryDef[] = COIN_CATEGORIES.flatMap((c, i) => {
    const result = categoryCoins[i];
    if (result.status === "rejected") {
      console.error(`Category ${c.id} unavailable:`, result.reason);
      return [];
    }
    return [{ name: c.name, coinIds: result.value.map((coin) => coin.id) }];
  });
  categoryDefs.push({ name: "TradFi", realWorldAssets: true });

  // The same rows, in the same order, as the scanner pages.
  const row = topSpotRow(spot.rows, "coin");
  const market = row && markets.find((m) => historyKey(m.venue.id, m.symbol) === row.key);
  const spotPerp = row && market ? toSpotPerpPick(market, row.feesBps) : null;

  return {
    fetchedAt,
    markets,
    venues: summarizeVenues(markets, logos),
    spotPerp,
    spotPerpGrade: row && spotPerp ? { grade: row.grade, status: row.status, failed: row.failed, summary: row.summary } : null,
    spotRowsEmpty: spot.rows.length === 0,
    perpPerp: pairs ? topPair(bestPairs(pairs.universe, Object.fromEntries(pairs.venues.map((v) => [v.id, v])), () => true)) : null,
    tradfi: topSpotRow(spot.rows, "rwa"),
    bestStaked: bestStakedRow(spot.efficientRows),
    categories: summarizeCategories(markets, categoryDefs),
    how: spotPerp ? howItWorksFigures(spotPerp, markets) : null,
  };
}

const DAY_SECONDS = 24 * 3600;
const DAY_TOLERANCE_SECONDS = 2 * 3600;

/**
 * Funding rates that changed most since the snapshot nearest 24 hours ago.
 * Null until Turso holds a snapshot from about a day ago.
 */
export async function getBiggestMoves(): Promise<Move[] | null> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });

  const db = getDb();
  if (!db) return null;
  let dayAgo: Snapshot | null;
  try {
    dayAgo = await snapshotNear(db, Math.floor(Date.now() / 1000) - DAY_SECONDS, DAY_TOLERANCE_SECONDS);
  } catch (error) {
    // The table only exists once the cron has run.
    if (error instanceof Error && error.message.includes("no such table")) return null;
    throw error;
  }
  if (!dayAgo) return null;
  const { markets } = await getMarketData();
  return biggestMoves(markets, dayAgo.hourlyRates, 3);
}
