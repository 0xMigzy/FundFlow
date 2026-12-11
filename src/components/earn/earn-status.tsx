"use client";

import { RefreshCw } from "lucide-react";
import { cn } from "cn";

import { useNow } from "@/components/use-polled-data";
import { staleSince, type EarnData } from "@/lib/earn-view";
import { formatAge, secondsSince } from "@/lib/math";

/** "Updated 30s ago" with the refresh button, and "Data delayed since 14:05" once a source is out of date. */
export function EarnStatus({
  data,
  stale,
  refreshing,
  onRefresh,
}: {
  data: EarnData;
  /** Phoenix's funding and prices are out of date: signing waits for a refresh. */
  stale: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const now = useNow(data.fetchedAt);
  const since = staleSince(data.freshness, now);
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <div className="flex items-center gap-2">
        <span className="tabular-nums">Updated {formatAge(secondsSince(data.fetchedAt, now))} ago</span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={refreshing ? "Refreshing rates" : "Refresh rates"}
          className="inline-flex size-9 items-center justify-center rounded-md border border-input text-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 max-sm:size-11"
        >
          <RefreshCw aria-hidden="true" className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")} />
        </button>
      </div>
      {since !== null && (
        <p role="status" className="text-foreground">
          Data delayed since{" "}
          <time dateTime={new Date(since).toISOString()} suppressHydrationWarning className="tabular-nums">
            {new Date(since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </time>
          .{stale && " Refresh before you earn."}
        </p>
      )}
    </div>
  );
}
