"use client";

import { useId } from "react";
import { cn } from "cn";

import { CheckBox } from "@/components/scan/comparison-venue-picker";
import { VenueIcon } from "@/components/venue-icon";
import { SUPPORTED_VENUE_IDS, type ScanVenue } from "@/lib/scan-routes";
import { toggleVenue } from "@/lib/venue-picker";

/**
 * "Hedge venues": Phoenix, BULK, Pacifica and Backpack as plain checkboxes.
 * Every route has at least one selected supported leg; none selected is
 * allowed (the table then shows its empty state).
 */
export function SupportedVenueCards({
  venues,
  selected,
  onChange,
}: {
  /** Every ScanVenue; the checkboxes show the supported ones. */
  venues: readonly ScanVenue[];
  /** Selected supported venue ids. */
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const ids = useId();
  const titleId = `${ids}-title`;
  const supported = SUPPORTED_VENUE_IDS.flatMap((id) => venues.find((v) => v.id === id && v.supported) ?? []);

  return (
    <div role="group" aria-labelledby={titleId} className="flex flex-wrap items-center gap-x-1 gap-y-1">
      <span id={titleId} className="mr-2 text-sm text-muted-foreground">
        Hedge venues<span className="sr-only">: every route includes at least one selected venue</span>
      </span>
      {supported.map((v) => {
        const on = selected.includes(v.id);
        const reasonId = `${ids}-${v.id}-reason`;
        return (
          <button
            key={v.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            aria-describedby={v.unavailable ? reasonId : undefined}
            onClick={() => onChange(toggleVenue(supported, selected, v.id))}
            title={v.unavailable ?? undefined}
            className="inline-flex min-h-9 items-center gap-2 rounded-md px-2 text-sm hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11"
          >
            <CheckBox checked={on} />
            <VenueIcon name={v.name} logo={v.logo} />
            <span className={cn(!on && "text-muted-foreground")}>{v.name}</span>
            {v.unavailable && (
              <span id={reasonId} className="text-xs text-muted-foreground">
                <span aria-hidden="true">· no data</span>
                <span className="sr-only">{v.unavailable}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
