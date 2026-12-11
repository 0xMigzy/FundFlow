import "server-only";

import { getSpotRows } from "@/lib/market-data";
import { bestHedge, homeTable, marketsTracked, payingHedges, type Paying } from "@/lib/overview-model";
import { getScanWire } from "@/lib/scan-data";
import type { ScanVenue } from "@/lib/scan-routes";
import type { SpotRow } from "@/lib/scanner-model";

export type OverviewData = {
  /** When Earn's market data was read (ms). */
  fetchedAt: number;
  /** The standard hedge Home leads with (overview-model bestHedge); null when none qualifies. */
  best: (Paying<SpotRow> & { unproven: boolean }) | null;
  /** Home's table: paying standard hedges by risk grade, then return (overview-model homeTable). */
  table: Paying<SpotRow>[];
  /** Earn's standard hedges with a positive Net ROC: what the table lists (its top 5). */
  passing: number;
  /** Markets read across Scan's venues; null when Scan's data fails. */
  marketsTracked: number | null;
  /** Scan's venues, for how many are live when the page renders; null when Scan's data fails. */
  venues: ScanVenue[] | null;
};

/**
 * Home's figures from Earn's rows (getSpotRows) and Scan's venues
 * (getScanWire), each kept fresh by its own cache. Throws when Earn's market
 * data fails; without Scan's data the venue figures are null.
 */
export async function getOverviewData(): Promise<OverviewData> {
  const [spot, scan] = await Promise.all([
    getSpotRows(),
    getScanWire().catch((error: unknown) => {
      console.error("Scan data unavailable:", error instanceof Error ? error.message : error);
      return null;
    }),
  ]);
  const paying = payingHedges(spot.rows);
  return {
    fetchedAt: spot.fetchedAt,
    best: bestHedge(paying),
    table: homeTable(paying),
    passing: paying.length,
    marketsTracked: scan ? marketsTracked(scan.venues) : null,
    venues: scan?.venues ?? null,
  };
}
