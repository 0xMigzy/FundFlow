"use client";

import { Check } from "lucide-react";
import { cn } from "cn";

import { FOCUS } from "@/components/scan/controls";
import { venueState, type VenueState } from "@/components/scan/figures";
import { VenueIcon } from "@/components/venue-icon";
import { formatInteger } from "@/lib/math";
import { SUPPORTED_VENUE_IDS, type ScanVenue } from "@/lib/scan-routes";
import { toggleVenue } from "@/lib/venue-picker";

const STATE_LABEL: Record<VenueState, string> = { live: "Live", delayed: "Delayed", stale: "Stale", noData: "No data" };
const STATE_DOT: Record<VenueState, string> = { live: "bg-positive", delayed: "bg-warning", stale: "bg-warning", noData: "bg-muted-foreground/50" };

/**
 * The four hedge venues (Phoenix, BULK, Pacifica, Backpack) as selectable
 * cards: all on by default, each toggles on its own; on is purple. Each shows
 * its data status and how many markets it lists. Every route includes at
 * least one selected card's venue; none selected empties the table.
 * A scroll-snap row on phones, four across from md.
 */
export function SupportedVenueCards({
  venues,
  selected,
  onChange,
  now,
}: {
  /** Every ScanVenue; the cards show the supported ones. */
  venues: readonly ScanVenue[];
  /** Selected supported venue ids. */
  selected: readonly string[];
  onChange: (next: string[]) => void;
  now: number;
}) {
  const supported = SUPPORTED_VENUE_IDS.flatMap((id) => venues.find((v) => v.id === id && v.supported) ?? []);
  return (
    <div
      role="group"
      aria-label="Hedge venues: every route includes at least one selected venue"
      className="relative -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:none] md:mx-0 md:grid md:grid-cols-4 md:overflow-visible md:px-0"
    >
      {supported.map((v) => {
        const on = selected.includes(v.id);
        const state = venueState(v, now);
        return (
          <button
            key={v.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            aria-label={`${v.name}: ${STATE_LABEL[state]}, ${formatInteger(v.markets)} markets`}
            title={v.unavailable ?? undefined}
            onClick={() => onChange(toggleVenue(supported, selected, v.id))}
            className={cn(
              "flex min-h-14 w-44 shrink-0 snap-start items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors duration-200 md:w-auto",
              FOCUS,
              on ? "border-primary bg-primary/10" : "border-border bg-card hover:bg-muted/60"
            )}
          >
            <VenueIcon name={v.name} logo={v.logo} className={cn("size-7 text-xs sm:size-7 sm:text-xs", !on && "opacity-60 grayscale")} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={cn("truncate font-medium", !on && "text-muted-foreground")}>{v.name}</span>
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", STATE_DOT[state])} />
                {STATE_LABEL[state]} · {formatInteger(v.markets)} {v.markets === 1 ? "market" : "markets"}
              </span>
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "inline-flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors duration-200",
                on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card"
              )}
            >
              {on && <Check className="size-3 animate-in duration-200 zoom-in-50" strokeWidth={3} />}
            </span>
          </button>
        );
      })}
    </div>
  );
}
