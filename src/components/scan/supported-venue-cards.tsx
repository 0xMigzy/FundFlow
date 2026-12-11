"use client";

import { useId } from "react";
import { TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { CheckBox } from "@/components/scan/comparison-venue-picker";
import { VenueIcon, VenueTypeBadge } from "@/components/venue-icon";
import { formatInteger } from "@/lib/math";
import { SUPPORTED_VENUE_IDS, type ScanVenue } from "@/lib/scan-routes";
import { countSelected, deselectAll, selectAll, toggleVenue } from "@/lib/venue-picker";

const FOCUS = "focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";
const LINK_BUTTON = cn(
  "min-h-9 rounded-md px-2 text-sm font-medium text-accent-foreground hover:bg-muted disabled:text-muted-foreground disabled:hover:bg-transparent max-sm:min-h-11",
  FOCUS
);

/**
 * "Supported hedge venues": Phoenix, BULK, Pacifica and Backpack as four
 * checkbox cards (the whole card toggles), with Select all / Deselect all.
 * Every route has at least one selected supported leg; none selected is
 * allowed (the table then shows its empty state).
 */
export function SupportedVenueCards({
  venues,
  selected,
  onChange,
}: {
  /** Every ScanVenue; the cards show the supported ones. */
  venues: readonly ScanVenue[];
  /** Selected supported venue ids. */
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const ids = useId();
  const titleId = `${ids}-title`;
  const noteId = `${ids}-note`;
  const supported = SUPPORTED_VENUE_IDS.flatMap((id) => venues.find((v) => v.id === id && v.supported) ?? []);
  const count = countSelected(supported, selected);

  return (
    <section aria-labelledby={titleId} aria-describedby={noteId} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={titleId} className="text-sm font-semibold">
          Supported hedge venues
        </h2>
        <span aria-live="polite" className="text-sm text-muted-foreground tabular-nums">
          {formatInteger(count.selected)} of {formatInteger(count.total)} selected
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button type="button" disabled={count.selected === count.total} onClick={() => onChange(selectAll(supported, selected))} className={LINK_BUTTON}>
            Select all
          </button>
          <button type="button" disabled={count.selected === 0} onClick={() => onChange(deselectAll(supported, selected))} className={LINK_BUTTON}>
            Deselect all
          </button>
        </div>
      </div>
      <ul className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {supported.map((v) => {
          const on = selected.includes(v.id);
          const reasonId = `${ids}-${v.id}-reason`;
          return (
            <li key={v.id} className="flex">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={`${v.name}, ${v.kind.toUpperCase()}`}
                aria-describedby={v.unavailable ? reasonId : undefined}
                onClick={() => onChange(toggleVenue(supported, selected, v.id))}
                className={cn(
                  "flex min-h-14 w-full items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 text-left shadow-xs transition-colors motion-reduce:transition-none",
                  FOCUS,
                  on ? "border-primary bg-accent/60 dark:bg-accent/10" : "border-border hover:border-input hover:bg-muted/40"
                )}
              >
                <VenueIcon name={v.name} logo={v.logo} className={cn("size-7 text-xs sm:size-7 sm:text-xs", !on && "opacity-60")} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-semibold">{v.name}</span>
                    <VenueTypeBadge type={v.kind} />
                  </span>
                  {v.unavailable && (
                    <span className="inline-flex items-center gap-1 text-xs text-warning" title={v.unavailable}>
                      <TriangleAlert aria-hidden="true" className="size-3 shrink-0" />
                      <span aria-hidden="true">No data</span>
                      <span id={reasonId} className="sr-only">
                        {v.unavailable}
                      </span>
                    </span>
                  )}
                </span>
                <CheckBox checked={on} />
              </button>
            </li>
          );
        })}
      </ul>
      <p id={noteId} className="text-sm text-muted-foreground">
        Every hedge route includes at least one selected supported venue.
      </p>
    </section>
  );
}
