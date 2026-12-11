"use client";

import { RefreshCw } from "lucide-react";
import { cn } from "cn";

import { venueFreshness, type VenueState } from "@/components/scan/figures";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatAge, formatInteger, secondsSince } from "@/lib/math";
import type { ScanVenue } from "@/lib/scan-routes";

const STATE_WORD: Record<Exclude<VenueState, "live">, string> = { delayed: "Delayed", stale: "Stale", noData: "No data" };

/** "N of M venues live"; when some aren't, a popover lists them and why, in plain text. */
function VenueCount({ venues, now }: { venues: readonly ScanVenue[]; now: number }) {
  const f = venueFreshness(venues, now);
  const text = `${formatInteger(f.live)} of ${formatInteger(f.total)} venues live`;
  if (f.issues.length === 0) return <span>{text}</span>;
  return (
    <Popover>
      <PopoverTrigger className="relative inline-flex min-h-8 items-center rounded-md px-1 -mx-1 text-foreground underline decoration-dotted underline-offset-2 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11">
        {text}
        <span className="sr-only">: show the venues that aren&apos;t live</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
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
 * Scan's live data line: "N of M venues live · updated X ago" and a refresh
 * button. When the payload is stale or the last refresh failed, "Data delayed
 * since HH:MM": the last good data's time, in the reader's local time.
 */
export function ScanStatus({
  venues,
  fetchedAt,
  now,
  delayed,
  failed,
  refreshing,
  onRefresh,
}: {
  venues: readonly ScanVenue[];
  /** When the shown payload was fetched (ms). */
  fetchedAt: number;
  now: number;
  /** The payload is stale. */
  delayed: boolean;
  /** The last refresh failed; the shown data is the last good payload. */
  failed: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const at = new Date(fetchedAt);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground tabular-nums">
      <VenueCount venues={venues} now={now} />
      <span aria-hidden="true">·</span>
      <span>
        updated{" "}
        <time dateTime={at.toISOString()} suppressHydrationWarning>
          {formatAge(secondsSince(fetchedAt, now))}
        </time>{" "}
        ago
      </span>
      <span role="status" className="contents">
        {(delayed || failed) && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-foreground">
              Data delayed since{" "}
              <time dateTime={at.toISOString()} suppressHydrationWarning>
                {at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </time>
              {failed && <span className="font-normal text-muted-foreground">: the last refresh failed</span>}
            </span>
          </>
        )}
      </span>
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
  );
}
