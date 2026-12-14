"use client";

import { RefreshCw } from "lucide-react";
import { cn } from "cn";

import { DataStatus } from "@/components/page-header";
import { carrySources, venueFreshness, type VenueState } from "@/components/scan/figures";
import { FOCUS } from "@/components/scan/controls";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SourceFreshness } from "@/lib/earn-view";
import { formatAge, formatInteger, secondsSince } from "@/lib/math";
import type { ScanVenue } from "@/lib/scan-routes";

const STATE_WORD: Record<VenueState, string> = { live: "Live", delayed: "Delayed", stale: "Stale", noData: "No data" };

type SourceItem = { key: string; name: string; state: VenueState; detail: string };

/** "N of M {noun} live"; a popover lists every source with its state and why. */
function SourceSummary({ noun, items, title }: { noun: string; items: readonly SourceItem[]; title: string }) {
  const live = items.filter((i) => i.state === "live").length;
  const text = `${formatInteger(live)} of ${formatInteger(items.length)} ${noun} live`;
  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          "-mx-1 inline-flex min-h-8 items-center rounded-md px-1 underline decoration-dotted underline-offset-2 hover:bg-muted max-sm:min-h-11",
          live < items.length ? "text-foreground" : "text-muted-foreground",
          FOCUS
        )}
      >
        {text}
        <span className="sr-only">: show each one&apos;s status</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <p className="font-medium">{title}</p>
        <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto text-[13px]">
          {items.map((i) => (
            <li key={i.key}>
              <span className="font-medium">{i.name}</span>
              <span className={cn(i.state === "live" ? "text-muted-foreground" : "text-warning")}> · {STATE_WORD[i.state]}</span>
              <span className="block text-muted-foreground">{i.detail}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Perp to perp's sources: every tracked venue, the ones not live first. */
export function VenueSources({ venues, now }: { venues: readonly ScanVenue[]; now: number }) {
  const { issues } = venueFreshness(venues, now);
  const flagged = new Set(issues.map((i) => i.venue.id));
  const items: SourceItem[] = [
    ...issues.map((i) => ({ key: i.venue.id, name: i.venue.name, state: i.state, detail: i.reason })),
    ...venues
      .filter((v) => !flagged.has(v.id))
      .map((v) => ({
        key: v.id,
        name: v.name,
        state: "live" as const,
        detail: `Updated ${formatAge(secondsSince(v.fetchedAt ?? now, now))} ago · ${formatInteger(v.markets)} ${v.markets === 1 ? "market" : "markets"}`,
      })),
  ];
  return <SourceSummary noun="venues" items={items} title="Venue data" />;
}

/** Cash & carry's sources: Phoenix's funding and prices, Jupiter's quotes and the stored history. */
export function CarrySources({ freshness, now }: { freshness: SourceFreshness; now: number }) {
  const items = carrySources(freshness, now).map((s) => ({
    key: s.source,
    name: s.label,
    state: s.state,
    detail: `Updated ${formatAge(secondsSince(s.updatedAt, now))} ago`,
  }));
  return <SourceSummary noun="sources" items={items} title="Data sources" />;
}

/**
 * A tab's status line: its sources' summary, "updated X ago", "● Live data"
 * or "● Delayed since HH:MM", and the refresh button.
 */
export function TabStatus({
  sources,
  fetchedAt,
  now,
  staleAfterMs,
  failed,
  refreshing,
  onRefresh,
}: {
  sources: React.ReactNode;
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
      {sources}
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
