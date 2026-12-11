"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ScanStatus } from "@/components/scan/scan-status";
import { nameList, venueState } from "@/components/scan/figures";
import { RouteTable } from "@/components/scan/route-table";
import { ScanFiltersBar } from "@/components/scan/scan-filters-bar";
import { ScanHeader } from "@/components/scan/scan-header";
import { SCAN_POLL_MS, useScanData } from "@/components/scan/use-scan-data";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { useNow } from "@/components/use-polled-data";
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
/** Past five poll intervals with no newer payload, the header says "Delayed since HH:MM". */
const SCAN_STALE_MS = 5 * SCAN_POLL_MS;

/** Scan: pick supported and comparison venues, filter, and compare each market's perp-to-perp funding routes, refreshed in the background. */
export function ScanView({ initial }: { initial: ScanWire | null }) {
  const scan = useScanData(initial);
  const data = scan.data;
  const venues = data?.venues ?? NO_VENUES;
  // null until the user changes the venues: every venue, including ones that start reporting later, stays selected.
  const [chosen, setChosen] = useState<VenueSelection | null>(null);
  const selection = useMemo(
    () => chosen ?? defaultSelection(venues),
    [chosen, venues],
  );
  const [filters, setFilters] = useState<ScanFilters>(DEFAULT_SCAN_FILTERS);
  const [sort, setSort] = useState<ScanSortKey>(DEFAULT_SCAN_SORT);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [selectedRoutes, setSelectedRoutes] = useState<
    Readonly<Record<string, string>>
  >({});
  const watchlist = useWatchlist();
  const now = useNow(data?.fetchedAt ?? 0);
  const venueMap = useMemo(
    () => new Map(venues.map((v) => [v.id, v])),
    [venues],
  );

  const ranked = useMemo(
    () =>
      data
        ? scanRows(data.markets, {
            selection,
            filters,
            watchlist: watchlist.keys,
            sort,
          })
        : [],
    [data, selection, filters, watchlist.keys, sort],
  );

  // A fresh ranking whenever the user changes sort, filters or venues, or refreshes by hand;
  // a background refresh keeps the rows where they were, new ones at the end.
  const signature = JSON.stringify([sort, filters, chosen, scan.manualCount]);
  const [order, setOrder] = useState<{
    signature: string;
    source: readonly ScanRowView[];
    keys: string[];
  }>({ signature: "", source: [], keys: [] });
  let shown: ScanRowView[];
  if (order.signature === signature && order.source === ranked) {
    shown = stableScanOrder(order.keys, ranked);
  } else {
    shown =
      order.signature === signature
        ? stableScanOrder(order.keys, ranked)
        : ranked;
    setOrder({
      signature,
      source: ranked,
      keys: shown.map((r) => r.market.key),
    });
  }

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
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5">
      <ScanHeader
        status={
          data && (
            <ScanStatus
              venues={venues}
              fetchedAt={data.fetchedAt}
              now={now}
              staleAfterMs={SCAN_STALE_MS}
              failed={scan.error !== null}
              refreshing={scan.refreshing}
              onRefresh={scan.refresh}
            />
          )
        }
      />
      {data ? (
        <section
          aria-label="Hedge opportunities"
          className="flex flex-col gap-3"
        >
          <ScanFiltersBar
            venues={venues}
            filters={filters}
            onFilters={(next) => setFilters((f) => ({ ...f, ...next }))}
            selection={selection}
            onSelection={setChosen}
            sort={sort}
            onSort={setSort}
            watchCount={watchlist.keys.length}
            onReset={reset}
          />
          {staleSupported.length > 0 && (
            <p
              role="status"
              className="text-sm text-pretty text-muted-foreground"
            >
              {nameList(staleSupported)}{" "}
              {staleSupported.length === 1 ? "has" : "have"} no current rates,
              so {staleSupported.length === 1 ? "its" : "their"} routes may be
              missing or out of date.
            </p>
          )}
          {shown.length === 0 ? (
            <p className="rounded-md border p-5 text-center text-muted-foreground">
              {empty}
            </p>
          ) : (
            <RouteTable
              rows={shown}
              venues={venueMap}
              sort={sort}
              onSort={setSort}
              expanded={expanded}
              onToggle={toggle}
              selected={selectedRoutes}
              onSelect={(marketKey, routeKey) =>
                setSelectedRoutes((s) => ({ ...s, [marketKey]: routeKey }))
              }
              watched={watchlist.keys}
              onStar={watchlist.toggle}
            />
          )}
          <p className="text-[13px] text-muted-foreground">
            Rates normalised to 8 hours · Gross APR is per leg, annualised,
            before fees.{" "}
            <Link
              href="/methodology"
              className="inline-flex items-center text-foreground underline underline-offset-2 max-sm:min-h-11"
            >
              Data &amp; methodology
            </Link>
          </p>
        </section>
      ) : scan.error ? (
        <div
          role="alert"
          className="flex flex-col items-center gap-3 rounded-md border p-6 text-center"
        >
          <p className="text-muted-foreground">{scan.error}</p>
          <button
            type="button"
            onClick={scan.refresh}
            disabled={scan.refreshing}
            className="inline-flex min-h-11 items-center rounded-md border border-input px-4 font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            Try again
          </button>
        </div>
      ) : (
        <ScannerSkeleton />
      )}
    </div>
  );
}
