"use client";

import { useMemo, useState } from "react";
import { TriangleAlert } from "lucide-react";

import { venueState } from "@/components/scan/figures";
import { RouteTable } from "@/components/scan/route-table";
import { ScanFiltersBar } from "@/components/scan/scan-filters-bar";
import { ScanFooter } from "@/components/scan/scan-footer";
import { ScanHeader } from "@/components/scan/scan-header";
import { ScanOpportunitiesHeader } from "@/components/scan/scan-opportunities-header";
import { SupportedVenueCards } from "@/components/scan/supported-venue-cards";
import { SCAN_POLL_MS, useScanData } from "@/components/scan/use-scan-data";
import { EmptyResults, ScannerSkeleton } from "@/components/scanner/parts";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { useNow } from "@/components/use-polled-data";
import { freshnessOf } from "@/lib/earn-view";
import { formatAge, secondsSince } from "@/lib/math";
import {
  DEFAULT_SCAN_FILTERS,
  DEFAULT_SCAN_SORT,
  defaultSelection,
  scanRows,
  stableScanOrder,
  type ScanWire,
  type ScanFilters,
  type ScanRowView,
  type ScanSortKey,
  type ScanVenue,
  type VenueSelection,
} from "@/lib/scan-routes";

const NO_VENUES: readonly ScanVenue[] = [];

/** "Phoenix", "Phoenix and BULK", "Phoenix, BULK and Pacifica". */
function nameList(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Scan: pick supported and comparison venues, filter, and compare each market's perp-to-perp funding routes, refreshed in the background. */
export function ScanView({ initial, solanaLogo }: { initial: ScanWire | null; solanaLogo: React.ReactNode }) {
  const scan = useScanData(initial);
  const data = scan.data;
  const venues = data?.venues ?? NO_VENUES;
  // null until the user changes the venues: every venue, including ones that start reporting later, stays selected.
  const [chosen, setChosen] = useState<VenueSelection | null>(null);
  const selection = useMemo(() => chosen ?? defaultSelection(venues), [chosen, venues]);
  const [filters, setFilters] = useState<ScanFilters>(DEFAULT_SCAN_FILTERS);
  const [sort, setSort] = useState<ScanSortKey>(DEFAULT_SCAN_SORT);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedRoutes, setSelectedRoutes] = useState<Readonly<Record<string, string>>>({});
  const watchlist = useWatchlist();
  const now = useNow(data?.fetchedAt ?? 0);
  const venueMap = useMemo(() => new Map(venues.map((v) => [v.id, v])), [venues]);

  const ranked = useMemo(
    () => (data ? scanRows(data.markets, { selection, filters, watchlist: watchlist.keys, sort }) : []),
    [data, selection, filters, watchlist.keys, sort]
  );

  // A fresh ranking whenever the user changes sort, filters or venues, or refreshes by hand;
  // a background refresh keeps the rows where they were, new ones at the end.
  const signature = JSON.stringify([sort, filters, chosen, scan.manualCount]);
  const [order, setOrder] = useState<{ signature: string; source: readonly ScanRowView[]; keys: string[] }>({ signature: "", source: [], keys: [] });
  let shown: ScanRowView[];
  if (order.signature === signature && order.source === ranked) {
    shown = stableScanOrder(order.keys, ranked);
  } else {
    shown = order.signature === signature ? stableScanOrder(order.keys, ranked) : ranked;
    setOrder({ signature, source: ranked, keys: shown.map((r) => r.market.key) });
  }
  const routeCount = shown.reduce((n, r) => n + r.routes.length, 0);

  const toggle = (key: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const reset = () => {
    setChosen(null);
    setFilters(DEFAULT_SCAN_FILTERS);
    setSort(DEFAULT_SCAN_SORT);
  };

  const payloadStale = data !== null && freshnessOf(now - data.fetchedAt, SCAN_POLL_MS) === "stale";
  const staleSupported = venues
    .filter((v) => v.supported && selection.supported.includes(v.id))
    .filter((v) => {
      const state = venueState(v, now);
      return state === "stale" || state === "noData";
    })
    .map((v) => v.name);

  const empty =
    selection.supported.length === 0
      ? "Select at least one supported hedge venue above: every route includes one."
      : data?.markets.length === 0
        ? "No routes are available right now. When the venues report funding, they show up here."
        : filters.watchOnly && watchlist.keys.length === 0
          ? "Nothing on your watchlist yet. Tap the star next to a market to add it."
          : filters.hedgeableOnly
            ? "No hedgeable routes match these filters. Turn off Hedgeable only to see every route."
            : "No markets match these filters.";

  return (
    <div className="flex flex-col gap-6 max-sm:gap-5">
      <ScanHeader />
      {data && (
        <>
          <SupportedVenueCards venues={venues} selected={selection.supported} onChange={(supported) => setChosen({ ...selection, supported })} />
          <ScanFiltersBar
            venues={venues}
            filters={filters}
            onFilters={(next) => setFilters((f) => ({ ...f, ...next }))}
            selection={selection}
            onSelection={setChosen}
            watchCount={watchlist.keys.length}
            onReset={reset}
          />
        </>
      )}
      <section aria-labelledby="opportunities-title" className="flex flex-col gap-3">
        {data ? (
          <>
            <ScanOpportunitiesHeader
              markets={shown.length}
              routes={routeCount}
              venues={venues}
              fetchedAt={data.fetchedAt}
              now={now}
              refreshing={scan.refreshing}
              onRefresh={scan.refresh}
              sort={sort}
              onSort={setSort}
            />
            {scan.error && (
              <p role="alert" className="flex items-center gap-2 text-sm text-warning">
                <TriangleAlert aria-hidden="true" className="size-4" />
                {scan.error}
              </p>
            )}
            {(payloadStale || staleSupported.length > 0) && (
              <p role="status" className="flex items-start gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-sm">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-destructive" />
                <span>
                  {payloadStale && <>Rates are out of date: the last successful update was {formatAge(secondsSince(data.fetchedAt, now))} ago. </>}
                  {staleSupported.length > 0 && (
                    <>
                      {nameList(staleSupported)} {staleSupported.length === 1 ? "has" : "have"} no current rates, so {staleSupported.length === 1 ? "its" : "their"}{" "}
                      routes may be missing or out of date.{" "}
                    </>
                  )}
                  Check the venue before trading.
                </span>
              </p>
            )}
            {shown.length === 0 ? (
              <EmptyResults>{empty}</EmptyResults>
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
                watched={watchlist.keys}
                onStar={watchlist.toggle}
              />
            )}
          </>
        ) : scan.error ? (
          <>
            <h2 id="opportunities-title" className="text-lg font-semibold">
              Hedge opportunities
            </h2>
            <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card p-6 text-center">
              <p className="text-muted-foreground">{scan.error}</p>
              <button
                type="button"
                onClick={scan.refresh}
                disabled={scan.refreshing}
                className="inline-flex min-h-11 items-center rounded-lg border border-input px-4 font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                Try again
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id="opportunities-title" className="text-lg font-semibold">
              Hedge opportunities
            </h2>
            <ScannerSkeleton />
          </>
        )}
      </section>
      <ScanFooter solanaLogo={solanaLogo} />
    </div>
  );
}
