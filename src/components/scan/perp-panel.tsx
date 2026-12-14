"use client";

import Link from "next/link";
import { useMemo } from "react";

import { EmptyState, LoadError, RefreshWarning, ResultCount } from "@/components/scan/controls";
import { nameList, parseStored, parseStringList, parseStringRecord, percentInputText, SORT_OPTIONS, venueState } from "@/components/scan/figures";
import { RouteTable } from "@/components/scan/route-table";
import { ScanFiltersBar } from "@/components/scan/scan-filters-bar";
import { TabStatus, VenueSources } from "@/components/scan/scan-status";
import { SupportedVenueCards } from "@/components/scan/supported-venue-cards";
import { SCAN_POLL_MS, useScanData } from "@/components/scan/use-scan-data";
import { useStableOrder } from "@/components/scan/use-stable-order";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { useNow } from "@/components/use-polled-data";
import { useSessionState } from "@/components/use-session-state";
import { formatInteger } from "@/lib/math";
import {
  DEFAULT_SCAN_FILTERS,
  DEFAULT_SCAN_SORT,
  defaultSelection,
  scanRows,
  stableScanOrder,
  type CategoryFilter,
  type RouteTypeFilter,
  type ScanFilters,
  type ScanMarket,
  type ScanRowView,
  type ScanSortKey,
  type ScanVenue,
  type ScanWire,
  type VenueSelection,
} from "@/lib/scan-routes";
import { selectAll } from "@/lib/venue-picker";

const NO_VENUES: readonly ScanVenue[] = [];
const NO_KEYS: readonly string[] = [];
const NO_ROUTES: Readonly<Record<string, string>> = {};
/** Past five poll intervals with no newer payload, the status says "Delayed since HH:MM". */
const SCAN_STALE_MS = 5 * SCAN_POLL_MS;

const CATEGORY_CHOICES: readonly CategoryFilter[] = ["all", "crypto", "stocks", "commodities"];
const ROUTE_TYPE_CHOICES: readonly RouteTypeFilter[] = ["all", "dex-dex", "dex-cex", "cex-cex"];
const parseFilters = (stored: unknown) => parseStored(stored, DEFAULT_SCAN_FILTERS, { category: CATEGORY_CHOICES, routeType: ROUTE_TYPE_CHOICES });
const parseSort = (stored: unknown): ScanSortKey | null => SORT_OPTIONS.find((o) => o.key === stored)?.key ?? null;
/** null: never changed, so every venue (including ones that start reporting later) stays selected. */
const parseSelection = (stored: unknown): VenueSelection | null => {
  if (typeof stored !== "object" || stored === null) return null;
  const { supported, comparison } = stored as Record<string, unknown>;
  const s = parseStringList(supported);
  const c = parseStringList(comparison);
  return s && c ? { supported: s, comparison: c } : null;
};

const rowKey = (row: ScanRowView) => row.market.key;

/** Perp to perp: pick the hedge and comparison venues, filter, and compare each market's best funding route; view only. */
export function PerpPanel({ initial }: { initial: ScanWire | null }) {
  const scan = useScanData(initial);
  const data = scan.data;
  const venues = data?.venues ?? NO_VENUES;
  const [chosen, setChosen] = useSessionState<VenueSelection | null>("scan:perp:venues", null, parseSelection);
  const selection = useMemo(() => chosen ?? defaultSelection(venues), [chosen, venues]);
  const [filters, setFilters] = useSessionState<ScanFilters>("scan:perp:filters", DEFAULT_SCAN_FILTERS, parseFilters);
  const [sort, setSort] = useSessionState<ScanSortKey>("scan:perp:sort", DEFAULT_SCAN_SORT, parseSort);
  const [expandedKeys, setExpandedKeys] = useSessionState<readonly string[]>("scan:perp:expanded", NO_KEYS, parseStringList);
  const expanded = useMemo(() => new Set(expandedKeys), [expandedKeys]);
  const [selectedRoutes, setSelectedRoutes] = useSessionState<Readonly<Record<string, string>>>("scan:perp:routes", NO_ROUTES, parseStringRecord);
  const now = useNow(data?.fetchedAt ?? 0);

  const venueMap = useMemo(() => new Map(venues.map((v) => [v.id, v])), [venues]);
  const ranked = useMemo(() => (data ? scanRows(data.markets, { selection, filters, sort }) : []), [data, selection, filters, sort]);
  // Re-ranked when the user changes sort, filters or venues, or refreshes by hand; polling keeps rows in place.
  const shown = useStableOrder(ranked, JSON.stringify([sort, filters, chosen, scan.manualCount]), rowKey, stableScanOrder);

  const onFilters = (next: Partial<ScanFilters>) => setFilters((f) => ({ ...f, ...next }));
  const toggle = (key: string) => setExpandedKeys((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));
  const reset = () => {
    setChosen(null);
    setFilters(DEFAULT_SCAN_FILTERS);
    setSort(DEFAULT_SCAN_SORT);
  };

  if (!data) {
    return scan.error ? <LoadError message={scan.error} refreshing={scan.refreshing} onRetry={scan.refresh} /> : <ScannerSkeleton />;
  }

  const supportedVenues = venues.filter((v) => v.supported);
  const staleSupported = supportedVenues
    .filter((v) => selection.supported.includes(v.id))
    .filter((v) => {
      const state = venueState(v, now);
      return state === "stale" || state === "noData";
    })
    .map((v) => v.name);

  return (
    <section aria-label="Perp to perp" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <ResultCount shown={formatInteger(shown.length)} total={formatInteger(data.markets.length)} />
        <TabStatus
          sources={<VenueSources venues={venues} now={now} />}
          fetchedAt={data.fetchedAt}
          now={now}
          staleAfterMs={SCAN_STALE_MS}
          failed={scan.error !== null}
          refreshing={scan.refreshing}
          onRefresh={scan.refresh}
        />
      </div>
      {scan.error !== null && <RefreshWarning fetchedAt={data.fetchedAt} refreshing={scan.refreshing} onRetry={scan.refresh} />}
      <SupportedVenueCards
        venues={venues}
        selected={selection.supported}
        onChange={(supported) => setChosen({ ...selection, supported })}
        now={now}
      />
      <ScanFiltersBar venues={venues} filters={filters} onFilters={onFilters} selection={selection} onSelection={setChosen} sort={sort} onSort={setSort} onReset={reset} />
      {staleSupported.length > 0 && (
        <p role="status" className="text-sm text-pretty text-muted-foreground">
          {nameList(staleSupported)} {staleSupported.length === 1 ? "has" : "have"} no current rates, so {staleSupported.length === 1 ? "its" : "their"} routes may be
          missing or out of date.
        </p>
      )}
      {shown.length === 0 ? (
        <PerpEmpty
          data={data.markets}
          selection={selection}
          filters={filters}
          sort={sort}
          onSelectAll={() => setChosen({ ...selection, supported: selectAll(supportedVenues, selection.supported) })}
          onFilters={onFilters}
          onReset={reset}
        />
      ) : (
        <RouteTable
          rows={shown}
          venues={venueMap}
          sort={sort}
          onSort={setSort}
          expanded={expanded}
          onToggle={toggle}
          selected={selectedRoutes}
          onSelect={(marketKey, routeKey) => setSelectedRoutes((s) => ({ ...s, [marketKey]: routeKey }))}
        />
      )}
      <p className="text-[13px] text-muted-foreground">
        Rates normalised to 8 hours · Gross APR is per leg, annualised, before fees.{" "}
        <Link href="/methodology" className="inline-flex items-center text-foreground underline underline-offset-2 max-sm:min-h-11">
          Data &amp; methodology
        </Link>
      </p>
    </section>
  );
}

/** Why no route is listed, with the one change that would list some. */
function PerpEmpty({
  data,
  selection,
  filters,
  sort,
  onSelectAll,
  onFilters,
  onReset,
}: {
  data: readonly ScanMarket[];
  selection: VenueSelection;
  filters: ScanFilters;
  sort: ScanSortKey;
  onSelectAll: () => void;
  onFilters: (next: Partial<ScanFilters>) => void;
  onReset: () => void;
}) {
  if (selection.supported.length === 0) {
    return (
      <EmptyState action={{ label: "Select all hedge venues", onClick: onSelectAll }}>
        Select at least one hedge venue above: every route includes Phoenix, BULK, Pacifica or Backpack.
      </EmptyState>
    );
  }
  if (data.length === 0) return <EmptyState>No routes are available right now. When the venues report funding, they show up here.</EmptyState>;
  const query = filters.query.trim();
  if (query && scanRows(data, { selection, filters: { ...DEFAULT_SCAN_FILTERS, query, hedgeableOnly: false, minApr: -Infinity }, sort }).length === 0) {
    return <EmptyState action={{ label: "Clear search", onClick: () => onFilters({ query: "" }) }}>No market matches “{query}”.</EmptyState>;
  }
  if (filters.minApr > 0 && scanRows(data, { selection, filters: { ...filters, minApr: -Infinity }, sort }).length > 0) {
    return (
      <EmptyState action={{ label: "Lower to 0%", onClick: () => onFilters({ minApr: 0 }) }}>
        No route pays at least {percentInputText(filters.minApr)}% Gross APR right now with these venues and filters.
      </EmptyState>
    );
  }
  if (filters.hedgeableOnly) {
    return (
      <EmptyState action={{ label: "Show every route", onClick: () => onFilters({ hedgeableOnly: false }) }}>
        No hedgeable routes match these filters.
      </EmptyState>
    );
  }
  return <EmptyState action={{ label: "Reset filters", onClick: onReset }}>No markets match these filters.</EmptyState>;
}
