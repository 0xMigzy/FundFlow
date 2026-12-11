"use client";

import { useMemo } from "react";

import { usePolledData, type PolledState } from "@/components/use-polled-data";
import { decodeScanData, type ScanData, type ScanWire } from "@/lib/scan-routes";

/**
 * How often Scan refetches in the background while the tab is visible. The
 * server's caches cap how fresh the rates can be (the venues' own APIs 30 s,
 * CoinGecko's other venues 10 min), so polling faster would only repeat them.
 */
export const SCAN_POLL_MS = 60_000;

const wireFetchedAt = (wire: ScanWire) => wire.fetchedAt;

/**
 * Scan's routes from /api/scan, polled every minute while the tab is visible
 * (src/components/use-polled-data.ts). The server sends them packed
 * (ScanWire); each new payload is unpacked once. A payload older than a
 * poll interval (the server cache served an old entry) is refetched at once.
 */
export function useScanData(initial: ScanWire | null): PolledState<ScanData> & { refresh: () => void } {
  const polled = usePolledData("/api/scan", initial, SCAN_POLL_MS, wireFetchedAt);
  const data = useMemo(() => (polled.data ? decodeScanData(polled.data) : null), [polled.data]);
  return { ...polled, data };
}
