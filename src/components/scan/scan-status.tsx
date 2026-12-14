"use client";

import { RefreshCw } from "lucide-react";
import { cn } from "cn";

import { pendingSources } from "@/components/live-sources";
import { LiveStatus, type LiveSource } from "@/components/live-status";
import { FOCUS } from "@/components/scan/controls";
import { formatAge, secondsSince } from "@/lib/math";

/**
 * A tab's status line: its sources' LiveStatus ("Live data" or "N of M live"),
 * "updated X ago" and the refresh button. Until the data is `settled` (checked
 * on this client), the status says "Loading…" and the age is left out: the
 * server's payload may be about to be replaced by a fresher one.
 */
export function TabStatus({
  sources,
  settled,
  fetchedAt,
  now,
  failed,
  refreshing,
  onRefresh,
}: {
  /** live-sources.ts venueLiveSources or carryLiveSources. */
  sources: readonly LiveSource[];
  settled: boolean;
  fetchedAt: number;
  now: number;
  /** The last refresh failed; the shown data is the last good payload. */
  failed: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground tabular-nums">
      <LiveStatus sources={settled ? sources : pendingSources(sources)} />
      {settled && (
        <>
          <span aria-hidden="true">·</span>
          <span>
            updated{" "}
            <time dateTime={new Date(fetchedAt).toISOString()}>
              {formatAge(secondsSince(fetchedAt, now))}
            </time>{" "}
            ago
          </span>
        </>
      )}
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        aria-label={refreshing ? "Refreshing rates" : failed ? "Refresh rates (the last refresh failed)" : "Refresh rates"}
        title={failed ? "The last refresh failed" : "Refresh rates"}
        className={cn(
          "ml-1 inline-flex size-9 flex-none items-center justify-center rounded-md border border-input text-foreground hover:bg-muted disabled:opacity-60 max-sm:size-11",
          FOCUS
        )}
      >
        <RefreshCw aria-hidden="true" className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")} />
      </button>
    </span>
  );
}
