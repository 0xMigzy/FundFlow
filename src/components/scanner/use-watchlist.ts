"use client";

import { useCallback, useSyncExternalStore } from "react";

// Starred asset keys, shared by both scanners and kept in this browser only.
const STORAGE_KEY = "fundflow:watchlist";
const EMPTY: readonly string[] = [];
const listeners = new Set<() => void>();
let cached: { raw: string | null; keys: readonly string[] } = { raw: null, keys: EMPTY };

function read(): readonly string[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked (private mode, policies): behave as an empty list.
  }
  if (raw === cached.raw) return cached.keys;
  let keys: readonly string[] = EMPTY;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) keys = parsed.filter((k): k is string => typeof k === "string");
  } catch {
    keys = EMPTY;
  }
  cached = { raw, keys };
  return keys;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Starred asset keys (localStorage) and a toggle. Empty during server rendering. */
export function useWatchlist() {
  const keys = useSyncExternalStore(subscribe, read, () => EMPTY);
  const toggle = useCallback((assetKey: string) => {
    const current = read();
    const next = current.includes(assetKey) ? current.filter((k) => k !== assetKey) : [...current, assetKey];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      return;
    }
    for (const l of listeners) l();
  }, []);
  return { keys, toggle };
}
