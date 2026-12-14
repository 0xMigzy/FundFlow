"use client";

import { useId } from "react";
import { RotateCcw } from "lucide-react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { ComparisonVenuePicker } from "@/components/scan/comparison-venue-picker";
import { ChoiceMenu, CONTROL, FILTER_ROW, MinAprField, ToggleChip, type Option } from "@/components/scan/controls";
import { SORT_OPTIONS } from "@/components/scan/figures";
import { SearchField } from "@/components/scanner/parts";
import type { CategoryFilter, RouteTypeFilter, ScanFilters, ScanSortKey, ScanVenue, VenueSelection } from "@/lib/scan-routes";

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

const SORTS: readonly Option<ScanSortKey>[] = SORT_OPTIONS.map((o) => ({ value: o.key, label: o.label }));

/** Minimum Gross APR presets (fractions). */
const MIN_APR_PRESETS = [0, 0.1, 0.15, 0.25, 0.5] as const;

/**
 * Perp to perp's controls: search, market category, comparison venues,
 * route type, minimum Gross APR, Hedgeable only, sort and reset.
 */
export function ScanFiltersBar({
  venues,
  filters,
  onFilters,
  selection,
  onSelection,
  sort,
  onSort,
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
  /** Filters, venue selections and sorting back to their defaults. */
  onReset: () => void;
}) {
  const ids = useId();
  return (
    <section aria-label="Perp to perp filters" className={FILTER_ROW}>
      <SearchField
        id={`${ids}-search`}
        label="Search markets"
        value={filters.query}
        onChange={(query) => onFilters({ query })}
        placeholder="Search markets"
        className="w-[180px] flex-none rounded-md max-sm:w-[160px] max-sm:basis-auto"
      />
      <ChoiceMenu label="market category" value={filters.category} options={CATEGORIES} onChange={(category) => onFilters({ category })} />
      <ComparisonVenuePicker venues={venues} selected={selection.comparison} onChange={(comparison) => onSelection({ ...selection, comparison })} />
      <ChoiceMenu label="route type" value={filters.routeType} options={ROUTE_TYPES} onChange={(routeType) => onFilters({ routeType })} />
      <span className="inline-flex flex-none items-center gap-1.5">
        <MinAprField label="Gross APR" value={filters.minApr} onChange={(minApr) => onFilters({ minApr })} presets={MIN_APR_PRESETS} />
        <InfoTip label="About the minimum Gross APR">
          Lists only routes whose funding spread, annualised per leg before fees, is at least this. A market&apos;s best route is the best one meeting it.
        </InfoTip>
      </span>
      <span className="inline-flex flex-none items-center gap-1.5">
        <ToggleChip on={filters.hedgeableOnly} onChange={(hedgeableOnly) => onFilters({ hedgeableOnly })}>
          Hedgeable only
        </ToggleChip>
        <InfoTip label="What hedgeable means">
          Both legs are tradeable perps with current funding data and a verified settlement interval, and the route meets the liquidity and execution requirements.
        </InfoTip>
      </span>
      <span className="flex flex-none items-center gap-2 xl:ml-auto">
        <ChoiceMenu label="Sort" compact value={sort} options={SORTS} onChange={onSort} />
        <button
          type="button"
          onClick={onReset}
          aria-label="Reset filters"
          title="Reset filters"
          className={cn(CONTROL, "w-9 justify-center px-0 text-muted-foreground hover:bg-muted hover:text-foreground max-sm:w-11")}
        >
          <RotateCcw aria-hidden="true" className="size-4" />
        </button>
      </span>
    </section>
  );
}
