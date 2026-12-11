"use client";

import { useId } from "react";
import { ChevronDown, RotateCcw, Star } from "lucide-react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import {
  CheckBox,
  ComparisonVenuePicker,
} from "@/components/scan/comparison-venue-picker";
import { SORT_OPTIONS } from "@/components/scan/figures";
import { FIELD, SearchField } from "@/components/scanner/parts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { VenueIcon } from "@/components/venue-icon";
import { formatInteger } from "@/lib/math";
import {
  SUPPORTED_VENUE_IDS,
  type CategoryFilter,
  type RouteTypeFilter,
  type ScanFilters,
  type ScanSortKey,
  type ScanVenue,
  type VenueSelection,
} from "@/lib/scan-routes";
import { toggleVenue } from "@/lib/venue-picker";

const FOCUS =
  "focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";
const CONTROL = cn(
  FIELD,
  "inline-flex flex-none items-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap shadow-none max-sm:min-h-11",
  FOCUS,
);

type Option<T extends string> = { value: T; label: string; hint?: string };

const CATEGORIES: readonly Option<CategoryFilter>[] = [
  { value: "all", label: "All markets" },
  { value: "crypto", label: "Crypto" },
  { value: "stocks", label: "Stocks" },
  { value: "commodities", label: "Commodities" },
];

const ROUTE_TYPES: readonly Option<RouteTypeFilter>[] = [
  { value: "all", label: "All routes" },
  { value: "dex-dex", label: "DEX ↔ DEX" },
  { value: "dex-cex", label: "DEX ↔ CEX" },
  { value: "cex-cex", label: "CEX ↔ CEX", hint: "Needs Backpack as one leg" },
];

const SORTS: readonly Option<ScanSortKey>[] = SORT_OPTIONS.map((o) => ({
  value: o.key,
  label: o.label,
}));

/** A single-choice dropdown: the trigger shows the chosen option (after an optional prefix); picking one closes the menu. */
function ChoiceMenu<T extends string>({
  label,
  compact,
  value,
  options,
  onChange,
}: {
  label: string;
  /** Show only the label on the trigger; the chosen option goes to its accessible name and tooltip. */
  compact?: boolean;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  const chosen = options.find((o) => o.value === value) ?? options[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title={compact ? `${label}: ${chosen.label}` : undefined}
        className={cn(CONTROL, "hover:bg-muted data-popup-open:bg-muted")}
      >
        {compact ? (
          <>
            {label}
            <span className="sr-only">: {chosen.label}</span>
          </>
        ) : (
          <>
            {chosen.label}
            <span className="sr-only">, {label}</span>
          </>
        )}
        <ChevronDown
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} className="w-auto min-w-44">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next: T) => onChange(next)}
        >
          {options.map((o) => (
            <DropdownMenuRadioItem
              key={o.value}
              value={o.value}
              closeOnClick
              className="min-h-9 max-sm:min-h-11"
            >
              <span className="flex flex-col">
                {o.label}
                {o.hint && (
                  <span className="text-xs text-muted-foreground">
                    {o.hint}
                  </span>
                )}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * "Hedge venues" as a dropdown of checkboxes: Phoenix, BULK, Pacifica and
 * Backpack. Every route has at least one selected supported leg; none
 * selected is allowed (the table then shows its empty state).
 */
function HedgeVenueMenu({
  venues,
  selected,
  onChange,
}: {
  venues: readonly ScanVenue[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const ids = useId();
  const supported = SUPPORTED_VENUE_IDS.flatMap(
    (id) => venues.find((v) => v.id === id && v.supported) ?? [],
  );
  const count = supported.filter((v) => selected.includes(v.id)).length;
  return (
    <Popover>
      <PopoverTrigger
        className={cn(CONTROL, "hover:bg-muted data-popup-open:bg-muted")}
      >
        Hedge
        <span className="font-normal text-muted-foreground tabular-nums">
          <span className="sr-only"> venues, </span>
          {formatInteger(count)}/{formatInteger(supported.length)}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Hedge venues"
        className="w-72 p-2"
      >
        <p className="px-2 pt-1 text-xs text-muted-foreground">
          Every route includes at least one selected venue.
        </p>
        <div
          role="group"
          aria-label="Hedge venues"
          className="flex flex-col gap-0.5"
        >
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
                className={cn(
                  "flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-muted max-sm:min-h-11",
                  FOCUS,
                )}
              >
                <CheckBox checked={on} />
                <VenueIcon name={v.name} logo={v.logo} />
                <span className={cn("flex-1", !on && "text-muted-foreground")}>
                  {v.name}
                </span>
                {v.unavailable && (
                  <span id={reasonId} className="text-xs text-muted-foreground">
                    <span aria-hidden="true">no data</span>
                    <span className="sr-only">{v.unavailable}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Scan's controls in one row: search, market category, comparison venues,
 * hedge venues, route type, Hedgeable only, Watchlist, sort and reset: one
 * row from 1280px; narrower, the row scrolls sideways.
 */
export function ScanFiltersBar({
  venues,
  filters,
  onFilters,
  selection,
  onSelection,
  sort,
  onSort,
  watchCount,
  onReset,
}: {
  /** Every ScanVenue (the comparison picker keeps the unsupported ones). */
  venues: readonly ScanVenue[];
  filters: ScanFilters;
  onFilters: (next: Partial<ScanFilters>) => void;
  selection: VenueSelection;
  onSelection: (next: VenueSelection) => void;
  sort: ScanSortKey;
  onSort: (key: ScanSortKey) => void;
  watchCount: number;
  /** Filters, venue selections, route type and sorting back to their defaults; the watchlist stays. */
  onReset: () => void;
}) {
  const ids = useId();
  return (
    <section
      aria-label="Filters"
      className="relative -mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:thin] xl:mx-0 xl:overflow-visible xl:px-0 xl:pb-0"
    >
      <SearchField
        id={`${ids}-search`}
        label="Search markets"
        value={filters.query}
        onChange={(query) => onFilters({ query })}
        placeholder="Search markets"
        className="w-[180px] flex-none rounded-md shadow-none"
      />
      <ChoiceMenu
        label="market category"
        value={filters.category}
        options={CATEGORIES}
        onChange={(category) => onFilters({ category })}
      />
      <ComparisonVenuePicker
        venues={venues}
        selected={selection.comparison}
        onChange={(comparison) => onSelection({ ...selection, comparison })}
      />
      <HedgeVenueMenu
        venues={venues}
        selected={selection.supported}
        onChange={(supported) => onSelection({ ...selection, supported })}
      />
      <ChoiceMenu
        label="route type"
        value={filters.routeType}
        options={ROUTE_TYPES}
        onChange={(routeType) => onFilters({ routeType })}
      />
      <span className="inline-flex flex-none items-center gap-1.5">
        <button
          type="button"
          aria-pressed={filters.hedgeableOnly}
          onClick={() => onFilters({ hedgeableOnly: !filters.hedgeableOnly })}
          className={cn(
            CONTROL,
            "hover:bg-muted",
            filters.hedgeableOnly && "border-foreground bg-muted",
          )}
        >
          Hedgeable only
        </button>
        <InfoTip label="What hedgeable means">
          Both legs are tradeable perps with current funding data and a verified
          settlement interval, and the route meets the liquidity and execution
          requirements.
        </InfoTip>
      </span>
      <button
        type="button"
        aria-pressed={filters.watchOnly}
        onClick={() => onFilters({ watchOnly: !filters.watchOnly })}
        title="Watchlist only"
        className={cn(
          CONTROL,
          "hover:bg-muted",
          filters.watchOnly && "border-foreground bg-muted",
        )}
      >
        <Star
          aria-hidden="true"
          className="size-4"
          fill={filters.watchOnly ? "currentColor" : "none"}
        />
        <span className="sr-only">Watchlist only, </span>
        <span className="font-normal text-muted-foreground tabular-nums">
          {formatInteger(watchCount)}
        </span>
      </button>
      <span className="flex flex-none items-center gap-2 xl:ml-auto">
        <ChoiceMenu
          label="Sort"
          compact
          value={sort}
          options={SORTS}
          onChange={onSort}
        />
        <button
          type="button"
          onClick={onReset}
          aria-label="Reset filters"
          title="Reset filters"
          className={cn(
            CONTROL,
            "w-9 justify-center px-0 text-muted-foreground hover:bg-muted hover:text-foreground max-sm:w-11",
          )}
        >
          <RotateCcw aria-hidden="true" className="size-4" />
        </button>
      </span>
    </section>
  );
}
