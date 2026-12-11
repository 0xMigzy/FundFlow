"use client";

import { useMemo, useState } from "react";

import { EarnFilters, type EarnFilterState } from "@/components/earn/earn-filters";
import { EarnHeader } from "@/components/earn/earn-header";
import { EarnStatus } from "@/components/earn/earn-status";
import { needsReview } from "@/components/earn/figures";
import { HedgeTable, type EarnSort } from "@/components/earn/hedge-table";
import { useEarnData } from "@/components/earn/use-earn-data";
import { HedgeDialog } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { useNow } from "@/components/use-polled-data";
import {
  DEFAULT_SIZE_USD,
  EXAMPLE_HOLD_DAYS,
  freshnessBySource,
  sortRows,
  stableOrder,
  type EarnData,
  type EarnSortKey,
} from "@/lib/earn-view";
import { formatInteger } from "@/lib/math";
import { filterRows, type SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

type Earning = { row: SpotRow; review: boolean; session: number; open: boolean };

const DEFAULT_SORT: EarnSort = { key: "roc", dir: "desc" };
/** Sorting by name or risk starts low to high; by figures, high to low. */
const FIRST_DIR: Record<EarnSortKey, EarnSort["dir"]> = { asset: "asc", risk: "asc", breakEven: "asc", roc: "desc" };

/**
 * `rows` sorted afresh whenever `signature` (sort, filters, a manual refresh) changes;
 * a background refresh keeps rows where they were, new ones at the end. `rows` must be memoised.
 */
function useStableSort(rows: readonly SpotRow[], sort: EarnSort, signature: string): SpotRow[] {
  const [order, setOrder] = useState<{ signature: string; source: readonly SpotRow[]; keys: string[] }>({ signature: "", source: [], keys: [] });
  if (order.signature === signature && order.source === rows) return stableOrder(order.keys, rows);
  const shown = order.signature === signature ? stableOrder(order.keys, rows) : sortRows(rows, sort.key, sort.dir, EXAMPLE_HOLD_DAYS);
  setOrder({ signature, source: rows, keys: shown.map((r) => r.key) });
  return shown;
}

/** Earn: every market the server lists, in one table, refreshed in the background. */
export function EarnView({ initial, initialQuery }: { initial: EarnData | null; initialQuery: string }) {
  const earn = useEarnData(initial);
  const [filters, setFilters] = useState<EarnFilterState>({
    query: initialQuery,
    marketType: initialQuery ? "all" : "crypto",
    watchOnly: false,
  });
  const [sort, setSort] = useState<EarnSort>(DEFAULT_SORT);
  const [earning, setEarning] = useState<Earning | null>(null);
  const watchlist = useWatchlist();
  const activation = usePhoenixActivation();
  const data = earn.data;
  const now = useNow(data?.fetchedAt ?? 0);

  const matched = useMemo(
    () => filterRows(data?.rows ?? [], { query: filters.query, marketType: filters.marketType, watchlist: filters.watchOnly ? watchlist.keys : null }),
    [data, filters.query, filters.marketType, filters.watchOnly, watchlist.keys]
  );
  const rows = useStableSort(matched, sort, JSON.stringify([sort, filters, earn.manualCount]));

  // Signing waits on Phoenix's funding and prices only. Stored Jupiter quotes just price the table's fee estimates: every
  // build fetches a fresh Jupiter route and Phoenix price, and simulates again before the wallet opens.
  const stale = data !== null && freshnessBySource(data.freshness, now).market === "stale";

  const onSort = (key: EarnSortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: FIRST_DIR[key] }));

  const noMatch =
    filters.watchOnly && watchlist.keys.length === 0 ? "Nothing on your watchlist yet. Tap the star next to a coin to add it." : "No markets match these filters.";

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 max-sm:gap-5">
      <EarnHeader />
      <EarnFilters value={filters} onChange={(next) => setFilters((f) => ({ ...f, ...next }))} watchCount={watchlist.keys.length} />
      {data ? (
        <>
          <EarnStatus data={data} stale={stale} refreshing={earn.refreshing} onRefresh={earn.refresh} />
          {earn.error && (
            <p role="alert" className="text-sm">
              {earn.error}
            </p>
          )}
          {rows.length === 0 ? (
            <p className="py-2">{data.rows.length === 0 ? "No Phoenix market with a Jupiter token pays shorts right now." : noMatch}</p>
          ) : (
            <HedgeTable
              rows={rows}
              sort={sort}
              onSort={onSort}
              watched={watchlist.keys}
              onStar={watchlist.toggle}
              activation={activation}
              onEarn={(row) => setEarning((e) => ({ row, review: needsReview(row), session: (e?.session ?? 0) + 1, open: true }))}
            />
          )}
          <p className="text-sm text-muted-foreground">
            Earns/yr is net of fees for a {formatInteger(EXAMPLE_HOLD_DAYS)}-day example hold at 1×, and can be negative. Funding changes hourly.
          </p>
        </>
      ) : earn.error ? (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="text-muted-foreground">{earn.error}</p>
          <button
            type="button"
            onClick={earn.refresh}
            disabled={earn.refreshing}
            className="inline-flex min-h-11 items-center rounded-md border border-input px-4 font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            Try again
          </button>
        </div>
      ) : (
        <ScannerSkeleton />
      )}

      {earning && (
        <HedgeDialog
          key={earning.session}
          row={earning.row}
          amountUsd={DEFAULT_SIZE_USD}
          holdDays={EXAMPLE_HOLD_DAYS}
          leverage={DEFAULT_LEVERAGE}
          review={earning.review}
          stale={stale}
          open={earning.open}
          onOpenChange={(o) => setEarning((e) => (e ? { ...e, open: o } : e))}
        />
      )}
    </div>
  );
}
