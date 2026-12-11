"use client";

import { ArrowDownUp, ChevronDown, CircleCheck, CircleOff, Clock, RefreshCw, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";

import { SORT_OPTIONS, sortLabel, venueFreshness, type VenueState } from "@/components/scan/figures";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { VenueIcon } from "@/components/venue-icon";
import { formatInteger } from "@/lib/math";
import type { ScanSortKey, ScanVenue } from "@/lib/scan-routes";

const STATE_WORD: Record<VenueState, string> = { live: "Live", delayed: "Delayed", stale: "Stale", noData: "No data" };
const STATE_ICON: Record<VenueState, LucideIcon> = { live: CircleCheck, delayed: Clock, stale: TriangleAlert, noData: CircleOff };
const STATE_TONE: Record<VenueState, string> = {
  live: "text-positive",
  delayed: "text-warning",
  stale: "text-destructive",
  noData: "text-muted-foreground",
};

const CONTROL =
  "inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-input bg-card px-2.5 text-sm text-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11";

const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

/** "N of M venues live", with the venues that aren't and why in a popover. */
function VenueStatus({ venues, now }: { venues: readonly ScanVenue[]; now: number }) {
  const f = venueFreshness(venues, now);
  const Icon = STATE_ICON[f.overall];
  const text = f.overall === "live" ? `All ${formatInteger(f.total)} venues live` : `${formatInteger(f.live)} of ${formatInteger(f.total)} venues live`;
  if (f.issues.length === 0) {
    return (
      <span className="inline-flex items-center gap-1">
        <Icon aria-hidden="true" className={cn("size-3.5", STATE_TONE[f.overall])} />
        <span className="font-medium text-foreground">{text}</span>
      </span>
    );
  }
  return (
    <Popover>
      <PopoverTrigger className="relative inline-flex min-h-8 items-center gap-1 rounded-md px-1 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11">
        <Icon aria-hidden="true" className={cn("size-3.5", STATE_TONE[f.overall])} />
        <span className="font-medium text-foreground underline decoration-dotted underline-offset-2">{text}</span>
        <span className="sr-only">: show the venues that aren&apos;t live</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <p className="font-medium">Venues not live</p>
        <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto text-[13px]">
          {f.issues.map(({ venue, state, reason }) => {
            const StateIcon = STATE_ICON[state];
            return (
              <li key={venue.id} className="flex gap-2">
                <VenueIcon name={venue.name} logo={venue.logo} className="mt-0.5" />
                <span className="min-w-0">
                  <span className="font-medium">{venue.name}</span>
                  <span className={cn("ml-1.5 inline-flex items-center gap-1 text-xs", STATE_TONE[state])}>
                    <StateIcon aria-hidden="true" className="size-3" />
                    {STATE_WORD[state]}
                  </span>
                  <span className="block text-muted-foreground">{reason}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** "Hedge opportunities", the counts, per-venue freshness, the last update, refresh and sort. */
export function ScanOpportunitiesHeader({
  markets,
  routes,
  venues,
  fetchedAt,
  now,
  refreshing,
  onRefresh,
  sort,
  onSort,
}: {
  markets: number;
  routes: number;
  venues: readonly ScanVenue[];
  fetchedAt: number;
  now: number;
  refreshing: boolean;
  onRefresh: () => void;
  sort: ScanSortKey;
  onSort: (key: ScanSortKey) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex flex-col gap-0.5">
        <h2 id="opportunities-title" className="text-lg font-semibold">
          Hedge opportunities
        </h2>
        <p role="status" className="text-sm text-muted-foreground tabular-nums">
          {plural(markets, "market", "markets")} · {plural(routes, "eligible route", "eligible routes")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground md:ml-auto">
        <VenueStatus venues={venues} now={now} />
        <span>
          Updated{" "}
          <time dateTime={new Date(fetchedAt).toISOString()} suppressHydrationWarning className="tabular-nums">
            {new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </time>
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={refreshing ? "Refreshing rates" : "Refresh rates"}
          className="inline-flex size-9 items-center justify-center rounded-lg border border-input bg-card text-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 max-sm:size-11"
        >
          <RefreshCw aria-hidden="true" className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")} />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger className={CONTROL}>
            <ArrowDownUp aria-hidden="true" className="size-4 text-muted-foreground" />
            <span className="sr-only">Sort by: </span>
            {sortLabel(sort)}
            <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sort} onValueChange={(v: ScanSortKey) => onSort(v)}>
                {SORT_OPTIONS.map((o) => (
                  <DropdownMenuRadioItem key={o.key} value={o.key} className="min-h-9 max-sm:min-h-11">
                    {o.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
