import "server-only";

import { cacheLife } from "next/cache";

import { getMarketData, getSpotRows } from "@/lib/market-data";
import { howItWorksFigures, type HowItWorksFigures } from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";

export type OverviewData = {
  fetchedAt: number;
  /** Earn's top three standard hedges (ranked over the example hold, EXAMPLE_HOLD_DAYS, at 1×), best first; the first is the hero's. */
  top: SpotRow[];
  /** How it works, filled in from the best hedge; null when Earn lists no hedge. */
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
