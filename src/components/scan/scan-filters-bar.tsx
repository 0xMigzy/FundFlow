"use client";

import { useId } from "react";
import { RotateCcw } from "lucide-react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { ComparisonVenuePicker } from "@/components/scan/comparison-venue-picker";
import { ChoiceMenu, CONTROL, FILTER_ROW, MinAprField, ToggleChip, type Option } from "@/components/scan/controls";
import { SORT_OPTIONS } from "@/components/scan/figures";
import { SearchField } from "@/components/scanner/parts";
import { formatPercent } from "@/lib/math";
import { SCAN_OUTLIER_APR, type CategoryFilter, type RouteTypeFilter, type ScanFilters, type ScanSortKey, type ScanVenue, type VenueSelection } from "@/lib/scan-routes";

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
 * route type, minimum Gross APR, Meets risk rules, Show outliers, sort and
 * reset. Wraps onto more lines as the screen narrows.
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
        placeholder="Search markets…"
        className="w-[180px] flex-none rounded-md"
      />
      <ChoiceMenu label="market category" value={filters.category} options={CATEGORIES} onChange={(category) => onFilters({ category })} />
      <ComparisonVenuePicker venues={venues} selected={selection.comparison} onChange={(comparison) => onSelection({ ...selection, comparison })} />
      <ChoiceMenu label="route type" value={filters.routeType} options={ROUTE_TYPES} onChange={(routeType) => onFilters({ routeType })} />
      <span className="inline-flex flex-none items-center gap-1.5">
        <MinAprField label="Gross APR" value={filters.minApr} onChange={(minApr) => onFilters({ minApr })} presets={MIN_APR_PRESETS} />
        <InfoTip label="About the minimum Gross APR">
          Show only routes whose Gross APR is at least this. Each market shows its best route that qualifies.
        </InfoTip>
      </span>
      <span className="inline-flex flex-none items-center gap-1.5">
        <ToggleChip on={filters.hedgeableOnly} onChange={(hedgeableOnly) => onFilters({ hedgeableOnly })}>
          Meets risk rules
        </ToggleChip>
        <InfoTip label="What meets risk rules means">
          Both legs are tradeable perps with current funding data and a verified settlement interval. The route also meets the liquidity and execution requirements.
        </InfoTip>
      </span>
      <span className="inline-flex flex-none items-center gap-1.5">
        <ToggleChip on={filters.showOutliers} onChange={(showOutliers) => onFilters({ showOutliers })}>
          Show outliers
        </ToggleChip>
        <InfoTip label="About outliers">
          Routes above {formatPercent(SCAN_OUTLIER_APR, { decimals: 0 })} Gross APR are hidden. Rates that high usually mean a venue data error or a market about to be
          delisted.
        </InfoTip>
      </span>
      <span className="ml-auto flex flex-none items-center gap-2">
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
