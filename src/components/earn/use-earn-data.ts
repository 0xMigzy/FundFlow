"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { EarnData } from "@/lib/earn-view";

/** How often Earn refetches in the background while the tab is visible. */
export const EARN_POLL_MS = 30_000;

export type EarnDataState = {
  /** The last successful payload; null until the first one arrives. */
  data: EarnData | null;
  /** The last refresh failed; `data` is still the last good payload. */
  error: string | null;
  /** A manual refresh is in flight. */
  refreshing: boolean;
  /** Counts successful manual refreshes: Earn re-sorts after each. */
  manualCount: number;
};

/**
 * Earn's data, polled every 30 seconds while the tab is visible, refetched on
 * return, one request at a time (a manual refresh replaces a background one),
 * keeping the last good payload when a refresh fails.
 */
export function useEarnData(initial: EarnData | null): EarnDataState & { refresh: () => void } {
  const [state, setState] = useState<EarnDataState>({ data: initial, error: null, refreshing: false, manualCount: 0 });
  const inFlight = useRef<{ controller: AbortController; manual: boolean } | null>(null);

  const load = useCallback(async (manual: boolean) => {
    const current = inFlight.current;
    if (current) {
      // A background poll never doubles up; a manual refresh replaces a poll.
      if (!manual || current.manual) return;
      current.controller.abort();
    }
    const controller = new AbortController();
    inFlight.current = { controller, manual };
    if (manual) setState((s) => ({ ...s, refreshing: true }));
    try {
      const res = await fetch("/api/earn", { signal: controller.signal, cache: "no-store" });
      const body: unknown = await res.json();
      if (!res.ok) throw new Error("Earn data unavailable");
      setState((s) => ({ data: body as EarnData, error: null, refreshing: false, manualCount: s.manualCount + (manual ? 1 : 0) }));
    } catch {
      if (controller.signal.aborted) return;
      setState((s) => ({
        ...s,
        refreshing: false,
        error: s.data ? "Couldn't refresh. Showing the last successful update." : "Rates couldn't load. Try again in a moment.",
      }));
    } finally {
      if (inFlight.current?.controller === controller) inFlight.current = null;
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      clearInterval(timer);
      timer = setInterval(() => void load(false), EARN_POLL_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        clearInterval(timer);
        return;
      }
      void load(false);
      start();
    };
    if (!document.hidden) start();
    // Without a server payload, fetch at once (after mount, so the effect itself sets no state).
    const first = initial ? undefined : setTimeout(() => void load(false), 0);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      inFlight.current?.controller.abort();
      inFlight.current = null;
    };
    // `initial` only matters on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const refresh = useCallback(() => void load(true), [load]);
  return { ...state, refresh };
}

// A shared clock, ticking every 5 seconds, for freshness labels.
let now = 0;
const listeners = new Set<() => void>();
let clock: ReturnType<typeof setInterval> | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  now = Date.now();
  clock ??= setInterval(() => {
    now = Date.now();
    for (const l of listeners) l();
  }, 5_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(clock);
      clock = undefined;
    }
  };
}

/** The current time in ms, ticking every 5 seconds; `fallback` on the server and first paint. */
export function useNow(fallback: number): number {
  return useSyncExternalStore(
    subscribe,
    () => now || fallback,
    () => fallback
  );
}
