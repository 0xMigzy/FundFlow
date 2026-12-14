"use client";

import { useCallback, useSyncExternalStore } from "react";

// Page state that outlives the page for the browser tab's session: Scan's
// tab, filters and sort survive going to Earn and back (or a reload). Kept in
// memory and in sessionStorage; never on the server.
const PREFIX = "fundflow:session:";
const values = new Map<string, unknown>();
const listeners = new Map<string, Set<() => void>>();
/** Keys whose value has been through `parse` (or was set here): read as is from then on, so snapshots stay stable. */
const checked = new Set<string>();

function load(key: string): void {
  if (values.has(key)) return;
  try {
    const raw = sessionStorage.getItem(PREFIX + key);
    if (raw !== null) values.set(key, JSON.parse(raw));
  } catch {
    // Storage blocked or a value from an older version: start from the default.
  }
}

/**
 * `[value, setValue]` like useState, shared by every component using `key`
 * and kept for the tab's session. `initial` (a stable constant) is the value
 * on the server, on first paint and when nothing is stored; `parse` turns a
 * stored value back into a valid one (null drops it).
 */
export function useSessionState<T>(key: string, initial: T, parse: (stored: unknown) => T | null = (v) => v as T): [T, (next: T | ((prev: T) => T)) => void] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const set = listeners.get(key) ?? new Set();
      set.add(listener);
      listeners.set(key, set);
      return () => set.delete(listener);
    },
    [key]
  );
  const getSnapshot = useCallback(() => {
    load(key);
    if (!values.has(key)) return initial;
    if (!checked.has(key)) {
      checked.add(key);
      const parsed = parse(values.get(key));
      if (parsed === null) values.delete(key);
      else values.set(key, parsed);
    }
    return values.has(key) ? (values.get(key) as T) : initial;
    // `initial` and `parse` are module-level constants at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const value = useSyncExternalStore(subscribe, getSnapshot, () => initial);

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      const prev = getSnapshot();
      const resolved = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
      values.set(key, resolved);
      checked.add(key);
      try {
        sessionStorage.setItem(PREFIX + key, JSON.stringify(resolved));
      } catch {
        // Private mode or quota: the value lasts until the page reloads.
      }
      for (const l of listeners.get(key) ?? []) l();
    },
    [key, getSnapshot]
  );
  return [value, setValue];
}
