import "server-only";

import { cacheLife } from "next/cache";

import { getCategoryCoins } from "@/lib/coingecko";
import { getMarketData, getSpotRows } from "@/lib/market-data";
import {
  howItWorksFigures,
  summarizeCategories,
  type CategoryDef,
  type CategorySummary,
  type HowItWorksFigures,
} from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";

export type OverviewData = {
  fetchedAt: number;
  /** Earn's top three standard hedges (ranked at the Standard hold, OVERVIEW_HOLD_DAYS, and 1×), best first; the first is the hero's. */
  top: SpotRow[];
  /** How it works, filled in from the best hedge; null when no hedge pays after fees. */
  how: HowItWorksFigures | null;
  /** Venue logos via CoinGecko, by venue id. */
  logos: Record<string, string>;
};

/** Earn's best hedges for Overview. Refreshed every 2 minutes; throws when the market data fails. */
export async function getOverviewData(): Promise<OverviewData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [{ markets }, spot] = await Promise.all([getMarketData(), getSpotRows()]);
  const top = spot.rows.slice(0, 3);
  return { fetchedAt: spot.fetchedAt, top, how: top[0] ? howItWorksFigures(top[0], markets) : null, logos: spot.logos };
}

// CoinGecko categories shown under "Where funding is highest".
const COIN_CATEGORIES = [
  { name: "Meme", id: "meme-token" },
  { name: "DeFi", id: "decentralized-finance-defi" },
  { name: "AI", id: "artificial-intelligence" },
  { name: "Layer 1", id: "layer-1" },
  { name: "Gaming", id: "gaming" },
  { name: "Layer 2", id: "layer-2" },
];

/** Funding by CoinGecko category for Scan. Refreshed every 2 minutes; throws when the market data fails. */
export async function getFundingCategoryData(): Promise<CategorySummary[]> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [{ markets }, categoryCoins] = await Promise.all([
    getMarketData(),
    Promise.allSettled(COIN_CATEGORIES.map((c) => getCategoryCoins(c.id))),
  ]);
  const defs: CategoryDef[] = COIN_CATEGORIES.flatMap((c, i) => {
    const result = categoryCoins[i];
    if (result.status === "rejected") {
      console.error(`Category ${c.id} unavailable:`, result.reason);
      return [];
    }
    return [{ name: c.name, coinIds: result.value.map((coin) => coin.id) }];
  });
  defs.push({ name: "TradFi", realWorldAssets: true });
  return summarizeCategories(markets, defs);
}
