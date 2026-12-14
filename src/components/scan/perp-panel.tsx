"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef } from "react";

import { venueLiveSources } from "@/components/live-sources";
import { EmptyState, LoadError, RefreshWarning, ResultCount } from "@/components/scan/controls";
import { nameList, parseStored, parseStringList, parseStringRecord, percentInputText, routeLinkAction, SORT_OPTIONS, venueState } from "@/components/scan/figures";
import { marketRowId } from "@/components/scan/route-parts";
import { RouteTable } from "@/components/scan/route-table";
import { ScanFiltersBar } from "@/components/scan/scan-filters-bar";
import { TabStatus } from "@/components/scan/scan-status";
import { SupportedVenueCards } from "@/components/scan/supported-venue-cards";
import { useScanData } from "@/components/scan/use-scan-data";
import { useStableOrder } from "@/components/scan/use-stable-order";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { useNow } from "@/components/use-polled-data";
import { useSessionState } from "@/components/use-session-state";
import { formatInteger, formatPercent } from "@/lib/math";
import {
  DEFAULT_SCAN_FILTERS,
  DEFAULT_SCAN_SORT,
  defaultSelection,
  SCAN_OUTLIER_APR,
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

/**
 * Perp to perp: pick the hedge and comparison venues, filter, and compare each
 * market's best funding route; view only. `focusKey` (from `?route=`) opens
 * that market's routes and scrolls to it once rates load; `onFocused` follows.
 */
export function PerpPanel({ initial, focusKey, onFocused }: { initial: ScanWire | null; focusKey: string | null; onFocused: () => void }) {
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

  // `?route=`: once this client has current rates, open that market (back to the default filters if only they list it), then scroll to its row.
  const scrollTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!focusKey || !data || !scan.settled) return;
    onFocused();
    const url = new URL(window.location.href);
    url.searchParams.delete("route");
    window.history.replaceState(window.history.state, "", url);
    const action = routeLinkAction(
      focusKey,
      ranked.map((r) => r.market.key),
      scanRows(data.markets, { selection: defaultSelection(data.venues), filters: DEFAULT_SCAN_FILTERS, sort: DEFAULT_SCAN_SORT }).map((r) => r.market.key)
    );
    if (action === "ignore") return;
    if (action === "resetAndExpand") {
      setChosen(null);
      setFilters(DEFAULT_SCAN_FILTERS);
      setSort(DEFAULT_SCAN_SORT);
    }
    setExpandedKeys((keys) => (keys.includes(focusKey) ? keys : [...keys, focusKey]));
    scrollTarget.current = focusKey;
  }, [focusKey, data, scan.settled, ranked, onFocused, setChosen, setFilters, setSort, setExpandedKeys]);
  useEffect(() => {
    const key = scrollTarget.current;
    if (!key) return;
    const row = document.getElementById(marketRowId(key));
    if (!row) return;
    scrollTarget.current = null;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    row.querySelector<HTMLElement>("button[aria-expanded]")?.focus({ preventScroll: true });
  });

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
          sources={venueLiveSources(venues, now)}
          settled={scan.settled}
          fetchedAt={data.fetchedAt}
          now={now}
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
      {scan.settled && staleSupported.length > 0 && (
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
      <p className="text-[13px] text-pretty text-muted-foreground">
        View only. You trade each leg on its own venue. Rates are per 8 hours. Gross APR is per leg, before fees.{" "}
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
  const lists = (f: ScanFilters) => scanRows(data, { selection, filters: f, sort }).length > 0;
  if (selection.supported.length === 0) {
    return (
      <EmptyState action={{ label: "Select all", onClick: onSelectAll }}>
        Select at least one hedge venue above. Every route includes Phoenix, BULK, Pacifica or Backpack.
      </EmptyState>
    );
  }
  if (data.length === 0) return <EmptyState>No routes right now. They appear when venues report funding.</EmptyState>;
  const query = filters.query.trim();
  if (query && !lists({ ...DEFAULT_SCAN_FILTERS, query, hedgeableOnly: false, minApr: -Infinity, showOutliers: true })) {
    return <EmptyState action={{ label: "Clear search", onClick: () => onFilters({ query: "" }) }}>No market matches “{query}”.</EmptyState>;
  }
  if (!filters.showOutliers && lists({ ...filters, showOutliers: true })) {
    return (
      <EmptyState action={{ label: "Show outliers", onClick: () => onFilters({ showOutliers: true }) }}>
        Only routes above {formatPercent(SCAN_OUTLIER_APR, { decimals: 0 })} Gross APR match these filters. They&apos;re hidden because rates that high usually mean a
        venue data error or a market about to be delisted.
      </EmptyState>
    );
  }
  if (filters.minApr > 0 && lists({ ...filters, minApr: -Infinity })) {
    return (
      <EmptyState action={{ label: "Lower to 0%", onClick: () => onFilters({ minApr: 0 }) }}>
        No route pays at least {percentInputText(filters.minApr)}% Gross APR right now with these venues and filters.
      </EmptyState>
    );
  }
  if (filters.hedgeableOnly) {
    return (
      <EmptyState action={{ label: "Show all routes", onClick: () => onFilters({ hedgeableOnly: false }) }}>
        No route that meets the risk rules matches these filters.
      </EmptyState>
    );
  }
  return <EmptyState action={{ label: "Reset filters", onClick: onReset }}>No markets match these filters.</EmptyState>;
}
