"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

export type PolledState<T> = {
  /** The last successful payload; null until the first one arrives. */
  data: T | null;
  /** The last refresh failed; `data` is still the last good payload. */
  error: string | null;
  /** A manual refresh is in flight. */
  refreshing: boolean;
  /** Counts successful manual refreshes: views re-sort after each. */
  manualCount: number;
};

/**
 * Whether the server's payload needs replacing at once rather than after a
 * full interval: there's none, or it was fetched (`fetchedAtMs`) more than
 * `intervalMs` before `nowMs`. The shared server cache can serve an old entry
 * while a fresh one builds, so a first visit after a quiet spell may get
 * minutes-old data. Without a timestamp, the payload is trusted as current.
 */
export function initialNeedsFetch(hasInitial: boolean, fetchedAtMs: number | null, nowMs: number, intervalMs: number): boolean {
  if (!hasInitial) return true;
  return fetchedAtMs !== null && nowMs - fetchedAtMs > intervalMs;
}

/**
 * JSON from `url`, polled every `intervalMs` while the tab is visible and
 * refetched on return, one request at a time (a manual refresh replaces a
 * background one), keeping the last good payload when a refresh fails. Data
 * only changes on a successful response. With `fetchedAt`, an initial payload
 * older than one interval is refetched on mount instead of after a wait.
 */
export function usePolledData<T>(
  url: string,
  initial: T | null,
  intervalMs: number,
  fetchedAt?: (data: T) => number
): PolledState<T> & { refresh: () => void } {
  const [state, setState] = useState<PolledState<T>>({ data: initial, error: null, refreshing: false, manualCount: 0 });
  const inFlight = useRef<{ controller: AbortController; manual: boolean } | null>(null);

  const load = useCallback(
    async (manual: boolean) => {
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
        const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const body: unknown = await res.json();
        if (!res.ok) throw new Error(`${url} unavailable`);
        setState((s) => ({ data: body as T, error: null, refreshing: false, manualCount: s.manualCount + (manual ? 1 : 0) }));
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
    },
    [url]
  );

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      clearInterval(timer);
      timer = setInterval(() => void load(false), intervalMs);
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
    // Without a server payload, or with one older than an interval, fetch at once (after mount, so the effect itself sets no state).
    const stale = initialNeedsFetch(initial !== null, initial !== null && fetchedAt ? fetchedAt(initial) : null, Date.now(), intervalMs);
    const first = stale ? setTimeout(() => void load(false), 0) : undefined;
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      inFlight.current?.controller.abort();
      inFlight.current = null;
    };
    // `initial` and `fetchedAt` only matter on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, intervalMs]);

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
