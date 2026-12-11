"use client";

import { usePolledData, type PolledState } from "@/components/use-polled-data";
import type { EarnData } from "@/lib/earn-view";

/** How often Earn refetches in the background while the tab is visible. */
export const EARN_POLL_MS = 30_000;

export type EarnDataState = PolledState<EarnData>;

const earnFetchedAt = (data: EarnData) => data.fetchedAt;

/** Earn's data from /api/earn, polled every 30 seconds while the tab is visible (src/components/use-polled-data.ts). */
export function useEarnData(initial: EarnData | null): EarnDataState & { refresh: () => void } {
  return usePolledData("/api/earn", initial, EARN_POLL_MS, earnFetchedAt);
}
