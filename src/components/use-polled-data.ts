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
  /**
   * The shown data has been checked against this client's clock: false on the
   * server and first paint, and while a payload older than an interval is
   * being replaced, so freshness isn't judged on a payload about to change.
   */
  settled: boolean;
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
 * The last good payload per URL, shared by every page polling it (Overview,
 * Scan and Earn all read /api/earn): a page opened again starts from it when
 * it's newer than the server's, instead of flashing older figures.
 */
const latest = new Map<string, unknown>();
/** Background requests in flight per URL: pages polling the same URL share one. */
const inFlightByUrl = new Map<string, Promise<unknown>>();

/** GET `url` as JSON, refusing a non-2xx answer. */
async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal, cache: "no-store" });
  const body: unknown = await res.json();
  if (!res.ok) throw new Error(`${url} unavailable`);
  return body;
}

/** One background request per URL at a time; its answer becomes the URL's latest. */
function sharedPoll(url: string): Promise<unknown> {
  let request = inFlightByUrl.get(url);
  if (!request) {
    request = getJson(url)
      .then((body) => {
        latest.set(url, body);
        return body;
      })
      .finally(() => inFlightByUrl.delete(url));
    inFlightByUrl.set(url, request);
  }
  return request;
}

/** The server's payload, or the URL's latest when that's newer (by `fetchedAt`; without it, only when there's no payload). */
function startingData<T>(url: string, initial: T | null, fetchedAt?: (data: T) => number): T | null {
  const cached = latest.get(url) as T | undefined;
  if (cached === undefined) return initial;
  if (initial === null) return cached;
  return fetchedAt && fetchedAt(cached) > fetchedAt(initial) ? cached : initial;
}

/**
 * JSON from `url`, polled every `intervalMs` while the tab is visible and
 * refetched on return, one request at a time (a manual refresh replaces a
 * background one; pages on the same URL share background requests), keeping
 * the last good payload when a refresh fails. Data only changes on a
 * successful response. With `fetchedAt`, an initial payload older than one
 * interval is refetched on mount instead of after a wait.
 */
export function usePolledData<T>(
  url: string,
  initial: T | null,
  intervalMs: number,
  fetchedAt?: (data: T) => number
): PolledState<T> & { refresh: () => void } {
  const [state, setState] = useState<PolledState<T>>(() => ({ data: startingData(url, initial, fetchedAt), error: null, refreshing: false, manualCount: 0, settled: false }));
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
        // A manual refresh always asks again; a background poll joins one already on its way.
        const body = manual ? await getJson(url, controller.signal) : await sharedPoll(url);
        if (controller.signal.aborted) return;
        if (manual) latest.set(url, body);
        setState((s) => ({ data: body as T, error: null, refreshing: false, manualCount: s.manualCount + (manual ? 1 : 0), settled: true }));
      } catch {
        if (controller.signal.aborted) return;
        setState((s) => ({
          ...s,
          refreshing: false,
          settled: true,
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
    // Without a payload, or with one older than an interval, fetch at once; else the payload counts as checked.
    // Both after mount, so the effect itself sets no state and the server and first paint agree.
    const shown = startingData(url, initial, fetchedAt);
    const stale = initialNeedsFetch(shown !== null, shown !== null && fetchedAt ? fetchedAt(shown) : null, Date.now(), intervalMs);
    const first = setTimeout(() => (stale ? void load(false) : setState((s) => (s.settled ? s : { ...s, settled: true }))), 0);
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
  // Only a stopped clock restarts from now: moving it for a later subscriber
  // would change every earlier one's snapshot without telling them.
  if (!clock) {
    now = Date.now();
    clock = setInterval(() => {
      now = Date.now();
      for (const l of listeners) l();
    }, 5_000);
  }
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
