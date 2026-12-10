import "server-only";

import { cacheLife } from "next/cache";

import type { Benchmark } from "@/lib/benchmark";
import { getExitLiquidityUsd } from "@/lib/coingecko";
import { getMarketData, getMarketMedians, getSpotRows, getStored } from "@/lib/market-data";
import { buildScanRows, type ScanRow } from "@/lib/scan";
import { SPOT_PERP_VENUE_ID } from "@/lib/venues";

export type ScanData = { fetchedAt: number; rows: ScanRow[] };

function unavailable<T>(what: string, empty: T) {
  return (error: unknown): T => {
    console.error(`${what} unavailable:`, error instanceof Error ? error.message : error);
    return empty;
  };
}

/**
 * Every Phoenix perp with its spot token, exit liquidity, market median, grade
 * and whether Earn hedges it. Refreshed every 2 minutes; throws when CoinGecko
 * fails. A missing median or exit liquidity shows as a dash.
 */
export async function getScanData(): Promise<ScanData> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const [data, stored, medians, spot] = await Promise.all([
    getMarketData(),
    getStored(),
    getMarketMedians().catch(unavailable("Market median", {} as Record<string, Benchmark>)),
    getSpotRows(),
  ]);
  // One CoinGecko onchain lookup per spot token (each cached 10 minutes, shared with Earn's checks).
  const withMint = [
    ...new Set(data.markets.filter((m) => m.venue.id === SPOT_PERP_VENUE_ID && data.spotMints[m.asset.key]).map((m) => m.asset.key)),
  ];
  const liquidity = await Promise.all(
    withMint.map((key) => getExitLiquidityUsd(data.spotMints[key]).catch(unavailable(`Exit liquidity for ${key}`, null)))
  );
  return {
    fetchedAt: data.fetchedAt,
    rows: buildScanRows({
      markets: data.markets,
      spotMints: data.spotMints,
      earnRows: spot.rows,
      medians,
      liquidity: Object.fromEntries(withMint.flatMap((key, i) => (liquidity[i] === null ? [] : [[key, liquidity[i]]]))),
      ...stored,
      now: new Date(),
    }),
  };
}
