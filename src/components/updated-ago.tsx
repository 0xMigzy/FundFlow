"use client";

import { useSyncExternalStore } from "react";

import { formatAge, secondsSince } from "@/lib/math";

// One shared one-second clock for every "updated … ago" on the page.
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => {
    now = Date.now();
    for (const l of listeners) l();
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** "12s ago", counting up from when the data was fetched. */
export function UpdatedAgo({ fetchedAt }: { fetchedAt: number }) {
  const current = useSyncExternalStore(
    subscribe,
    () => now,
    () => fetchedAt
  );
  return <>{formatAge(secondsSince(fetchedAt, current))} ago</>;
}
