"use client";

import { useId } from "react";
import { ChevronDown, RotateCcw } from "lucide-react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { ComparisonVenuePicker } from "@/components/scan/comparison-venue-picker";
import { FIELD, SearchField, WatchlistToggle } from "@/components/scanner/parts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import type { CategoryFilter, RouteTypeFilter, ScanFilters, ScanVenue, VenueSelection } from "@/lib/scan-routes";

const FOCUS = "focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";
const CONTROL = cn(FIELD, "inline-flex items-center gap-1.5 px-3 text-sm font-medium whitespace-nowrap", FOCUS);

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

/** A single-choice dropdown: the trigger shows the chosen option; picking one closes the menu. */
function ChoiceMenu<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  const chosen = options.find((o) => o.value === value) ?? options[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`${label}: ${chosen.label}`} className={cn(CONTROL, "hover:bg-muted data-popup-open:bg-muted")}>
        {chosen.label}
        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} className="w-auto min-w-44">
        <DropdownMenuRadioGroup value={value} onValueChange={(next: T) => onChange(next)}>
          {options.map((o) => (
            <DropdownMenuRadioItem key={o.value} value={o.value} closeOnClick className="min-h-9 max-sm:min-h-11">
              <span className="flex flex-col">
                {o.label}
                {o.hint && <span className="text-xs text-muted-foreground">{o.hint}</span>}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Scan's toolbar: search, market category, comparison venues, route type,
 * Hedgeable only, Watchlist only and Reset filters. Wraps onto more lines
 * on narrow screens; on phones the comparison venues open in a sheet.
 */
export function ScanFiltersBar({
  venues,
  filters,
  onFilters,
  selection,
  onSelection,
  watchCount,
  onReset,
}: {
  /** Every ScanVenue (the comparison picker keeps the unsupported ones). */
  venues: readonly ScanVenue[];
  filters: ScanFilters;
  onFilters: (next: Partial<ScanFilters>) => void;
  selection: VenueSelection;
  onSelection: (next: VenueSelection) => void;
  watchCount: number;
  /** Filters, venue selections, route type and sorting back to their defaults; the watchlist stays. */
  onReset: () => void;
}) {
  const ids = useId();
  return (
    <section aria-label="Filters" className="flex flex-wrap items-center gap-2">
      <SearchField
        id={`${ids}-search`}
        label="Search markets"
        value={filters.query}
        onChange={(query) => onFilters({ query })}
        placeholder="Search markets"
        className="w-[220px]"
      />
      <ChoiceMenu label="Market category" value={filters.category} options={CATEGORIES} onChange={(category) => onFilters({ category })} />
      <ComparisonVenuePicker venues={venues} selected={selection.comparison} onChange={(comparison) => onSelection({ ...selection, comparison })} />
      <ChoiceMenu label="Route type" value={filters.routeType} options={ROUTE_TYPES} onChange={(routeType) => onFilters({ routeType })} />
      <span className="inline-flex items-center gap-1.5">
        <label className={cn(FIELD, "inline-flex cursor-pointer items-center gap-2 px-3 text-sm font-medium whitespace-nowrap")}>
          <Switch aria-labelledby={`${ids}-hedgeable`} checked={filters.hedgeableOnly} onCheckedChange={(hedgeableOnly) => onFilters({ hedgeableOnly })} />
          <span id={`${ids}-hedgeable`}>Hedgeable only</span>
        </label>
        <InfoTip label="What hedgeable means">
          Both legs are tradeable perps with current funding data and a verified settlement interval, and the route meets the liquidity and execution
          requirements.
        </InfoTip>
      </span>
      <WatchlistToggle on={filters.watchOnly} count={watchCount} onChange={(watchOnly) => onFilters({ watchOnly })} />
      <button type="button" onClick={onReset} className={cn(CONTROL, "border-transparent bg-transparent text-muted-foreground shadow-none hover:bg-muted hover:text-foreground md:ml-auto")}>
        <RotateCcw aria-hidden="true" className="size-4" />
        Reset filters
      </button>
    </section>
  );
}
