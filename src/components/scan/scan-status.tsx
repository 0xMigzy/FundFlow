"use client";

import { RefreshCw } from "lucide-react";
import { cn } from "cn";

import { DataStatus } from "@/components/page-header";
import { venueFreshness, type VenueState } from "@/components/scan/figures";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatAge, formatInteger, secondsSince } from "@/lib/math";
import type { ScanVenue } from "@/lib/scan-routes";

const STATE_WORD: Record<Exclude<VenueState, "live">, string> = { delayed: "Delayed", stale: "Stale", noData: "No data" };

/** "N of M venues live"; when some aren't, a popover lists them and why. */
function VenueCount({ venues, now }: { venues: readonly ScanVenue[]; now: number }) {
  const f = venueFreshness(venues, now);
  const text = `${formatInteger(f.live)} of ${formatInteger(f.total)} venues live`;
  if (f.issues.length === 0) return <span>{text}</span>;
  return (
    <Popover>
      <PopoverTrigger className="-mx-1 inline-flex min-h-8 items-center rounded-md px-1 text-foreground underline decoration-dotted underline-offset-2 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11">
        {text}
        <span className="sr-only">: show the venues that aren&apos;t live</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <p className="font-medium">Venues not live</p>
        <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto text-[13px]">
          {f.issues.map(({ venue, state, reason }) => (
            <li key={venue.id}>
              <span className="font-medium">{venue.name}</span>
              <span className="text-muted-foreground"> · {STATE_WORD[state]}</span>
              <span className="block text-muted-foreground">{reason}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The page header's status for Scan: "N of M venues live · updated X ago",
 * then "● Live data" or "● Delayed since HH:MM", and a refresh button.
 */
export function ScanStatus({
  venues,
  fetchedAt,
  now,
  staleAfterMs,
  failed,
  refreshing,
  onRefresh,
}: {
  venues: readonly ScanVenue[];
  fetchedAt: number;
  now: number;
  staleAfterMs: number;
  /** The last refresh failed; the shown data is the last good payload. */
  failed: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground tabular-nums">
      <VenueCount venues={venues} now={now} />
      <span aria-hidden="true">·</span>
      <span>
        updated{" "}
        <time dateTime={new Date(fetchedAt).toISOString()} suppressHydrationWarning>
          {formatAge(secondsSince(fetchedAt, now))}
        </time>{" "}
        ago
      </span>
      <span aria-hidden="true">·</span>
      <DataStatus fetchedAt={fetchedAt} staleAfterMs={staleAfterMs} />
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        aria-label={refreshing ? "Refreshing rates" : failed ? "Refresh rates (the last refresh failed)" : "Refresh rates"}
        title={failed ? "The last refresh failed" : undefined}
        className="ml-1 inline-flex size-9 flex-none items-center justify-center rounded-md border border-input text-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 max-sm:size-11"
      >
        <RefreshCw aria-hidden="true" className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")} />
      </button>
    </span>
  );
}
