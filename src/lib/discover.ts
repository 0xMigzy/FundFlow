import "server-only";

import { cacheLife } from "next/cache";

import {
  getCategoryCoinIds,
  getCoins,
  getExchangeLogos,
  getRwas,
  getSolanaMints,
  getSolanaPerpTickers,
  type AssetInfo,
} from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import {
  bestPerpPerp,
  bestSpotPerp,
  bestTradfi,
  biggestMoves,
  evaluateSpotPerp,
  howItWorksFigures,
  spotPerpCandidates,
  summarizeCategories,
  summarizeVenues,
  toMarkets,
  type CategoryDef,
  type CategorySummary,
  type HowItWorksFigures,
  type Market,
  type Move,
  type PerpPerpPick,
  type SpotPerpPick,
  type TradfiPick,
  type VenueSummary,
} from "@/lib/discover-model";
import { spotRoundTripReturnUsd } from "@/lib/jupiter";
import { snapshotNear, type Snapshot } from "@/lib/snapshot-store";
import { SPOT_PERP_SIZE_USD } from "@/lib/venues";

// CoinGecko categories shown under "Where funding is highest".
const COIN_CATEGORIES = [
  { name: "Meme", id: "meme-token" },
  { name: "DeFi", id: "decentralized-finance-defi" },
  { name: "AI", id: "artificial-intelligence" },
  { name: "Layer 1", id: "layer-1" },
  { name: "Gaming", id: "gaming" },
  { name: "Layer 2", id: "layer-2" },
];

// Spot + perp candidates priced with live Jupiter quotes (two quotes each).
const SPOT_QUOTES = 3;

export type DiscoverData = {
  fetchedAt: number;
  markets: Market[];
  venues: VenueSummary[];
  spotPerp: SpotPerpPick | null;
  /** True when there were spot + perp candidates but no Jupiter quote came back. */
  spotQuotesFailed: boolean;
  perpPerp: PerpPerpPick | null;
  tradfi: TradfiPick | null;
  categories: CategorySummary[];
  how: HowItWorksFigures | null;
};

const IDS_PER_REQUEST = 250;

async function coinInfo(ids: string[]): Promise<Record<string, AssetInfo>> {
  const sorted = [...new Set(ids)].sort();
  const chunks: string[][] = [];
  for (let i = 0; i < sorted.length; i += IDS_PER_REQUEST) chunks.push(sorted.slice(i, i + IDS_PER_REQUEST));
  return Object.assign({}, ...(await Promise.all(chunks.map((c) => getCoins(c)))));
}

async function priceSpotPerp(market: Market, mint: string): Promise<SpotPerpPick | null> {
  try {
    return evaluateSpotPerp(market, await spotRoundTripReturnUsd(mint, SPOT_PERP_SIZE_USD));
  } catch (error) {
    console.error(`Spot quote for ${market.asset.symbol} unavailable:`, error);
    return null;
  }
}

/** Everything Discover shows except the 24h moves. Refreshed every 2 minutes; throws when CoinGecko fails. */
export async function getDiscoverData(): Promise<DiscoverData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });

  const { tickers, fetchedAt } = await getSolanaPerpTickers();
  const coinIds = tickers.flatMap((t) => (t.coinId ? [t.coinId] : []));
  const rwaIds = [...new Set(tickers.flatMap((t) => (t.rwaId ? [t.rwaId] : [])))].sort();
  const [coins, rwas, logos, mints, categoryIds] = await Promise.all([
    coinInfo(coinIds),
    getRwas(rwaIds),
    getExchangeLogos(),
    getSolanaMints(),
    Promise.allSettled(COIN_CATEGORIES.map((c) => getCategoryCoinIds(c.id))),
  ]);
  const markets = toMarkets(tickers, coins, rwas);

  const categoryDefs: CategoryDef[] = COIN_CATEGORIES.flatMap((c, i) => {
    const result = categoryIds[i];
    if (result.status === "rejected") {
      console.error(`Category ${c.id} unavailable:`, result.reason);
      return [];
    }
    return [{ name: c.name, coinIds: result.value }];
  });
  categoryDefs.push({ name: "TradFi", realWorldAssets: true });

  // Quotes run one after another: Jupiter's keyless tier allows one call every 2 seconds.
  const candidates = spotPerpCandidates(markets, SPOT_QUOTES, (coinId) => Object.hasOwn(mints, coinId));
  const priced: SpotPerpPick[] = [];
  for (const market of candidates) {
    const pick = await priceSpotPerp(market, mints[market.asset.id]);
    if (pick) priced.push(pick);
  }
  const spotPerp = bestSpotPerp(priced);

  return {
    fetchedAt,
    markets,
    venues: summarizeVenues(markets, logos),
    spotPerp,
    spotQuotesFailed: candidates.length > 0 && priced.length === 0,
    perpPerp: bestPerpPerp(markets),
    tradfi: bestTradfi(markets, new Date()),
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
  const { markets } = await getDiscoverData();
  return biggestMoves(markets, dayAgo.rates, 3);
}
