"use client";

import { useEffect, useMemo, useState } from "react";
import { TriangleAlert } from "lucide-react";

import { EarnFilters, type EarnFilterState } from "@/components/earn/earn-filters";
import { EarnFooter } from "@/components/earn/earn-footer";
import { EarnHeader } from "@/components/earn/earn-header";
import { clampLeverage, needsReview, standardMax } from "@/components/earn/figures";
import { HedgeTypeCards } from "@/components/earn/hedge-type-cards";
import { OpportunitiesHeader } from "@/components/earn/opportunities-header";
import { OpportunitiesTable, type EarnSort } from "@/components/earn/opportunities-table";
import { useEarnData } from "@/components/earn/use-earn-data";
import { HedgeDialog } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { EmptyResults, ScannerSkeleton } from "@/components/scanner/parts";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { useNow } from "@/components/use-polled-data";
import {
  DEFAULT_SIZE_USD,
  EXAMPLE_HOLD_DAYS,
  freshnessBySource,
  parseSizeUsd,
  sortRows,
  stableOrder,
  type EarnData,
  type EarnSortKey,
  type HedgeType,
} from "@/lib/earn-view";
import { formatInteger } from "@/lib/math";
import { filterRows, type SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

type Hedge = { row: SpotRow; type: HedgeType; margin: string; leverage: number; review: boolean; session: number; open: boolean };

const DEFAULT_SORT: EarnSort = { key: "roc", dir: "desc" };
/** Sorting by name or risk starts low to high; by figures, high to low. */
const FIRST_DIR: Record<EarnSortKey, EarnSort["dir"]> = { asset: "asc", risk: "asc", breakEven: "asc", roc: "desc", funding: "desc" };

/** Earn: pick a hedge type, filter and size, then the opportunities it has, refreshed in the background. */
export function EarnView({ initial, initialQuery, solanaLogo }: { initial: EarnData | null; initialQuery: string; solanaLogo: React.ReactNode }) {
  const earn = useEarnData(initial);
  const [type, setType] = useState<HedgeType>("standard");
  const [filters, setFilters] = useState<EarnFilterState>({
    query: initialQuery,
    marketType: initialQuery ? "all" : "crypto",
    watchOnly: false,
    sizeText: formatInteger(DEFAULT_SIZE_USD),
  });
  const [sort, setSort] = useState<EarnSort>(DEFAULT_SORT);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [hedge, setHedge] = useState<Hedge | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const watchlist = useWatchlist();
  const activation = usePhoenixActivation();
  const now = useNow(earn.data?.fetchedAt ?? 0);

  const size = parseSizeUsd(filters.sizeText);
  const amountUsd = size.ok ? size.value : DEFAULT_SIZE_USD;
  const holdDays = EXAMPLE_HOLD_DAYS;
  const data = earn.data;

  const filtered = useMemo(() => {
    if (!data) return [];
    const rows = type === "standard" ? data.rows : data.efficientRows;
    return filterRows(rows, {
      query: filters.query,
      marketType: type === "standard" ? filters.marketType : "all",
      watchlist: filters.watchOnly ? watchlist.keys : null,
    });
  }, [data, type, filters.query, filters.marketType, filters.watchOnly, watchlist.keys]);

  // A fresh sort whenever the user changes type, sort or filters, or refreshes by hand;
  // a background refresh keeps the rows where they were, new ones at the end.
  const signature = JSON.stringify([type, sort, filters.query, filters.marketType, filters.watchOnly, earn.manualCount]);
  const [order, setOrder] = useState<{ signature: string; source: readonly SpotRow[]; keys: string[] }>({ signature: "", source: [], keys: [] });
  let shown: SpotRow[];
  if (order.signature === signature && order.source === filtered) {
    shown = stableOrder(order.keys, filtered);
  } else {
    shown = order.signature === signature ? stableOrder(order.keys, filtered) : sortRows(filtered, sort.key, sort.dir, holdDays);
    setOrder({ signature, source: filtered, keys: shown.map((r) => r.key) });
  }

  const fresh = data ? freshnessBySource(data.freshness, now) : null;
  // Signing waits on Phoenix's funding and prices only. Stored Jupiter quotes just price the table's fee estimates: every
  // build fetches a fresh Jupiter route and Phoenix price, and simulates again before the wallet opens (src/lib/hedge.ts).
  const stale = fresh !== null && fresh.market === "stale";

  // After switching to Standard from the dialog, bring the row into view.
  useEffect(() => {
    if (!focusKey) return;
    const el = document.getElementById(`d-details-${focusKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
  }, [focusKey]);

  const open = (row: SpotRow, rowType: HedgeType, leverage: number) =>
    setHedge((h) => ({
      row,
      type: rowType,
      margin: rowType === "standard" ? "USDC" : row.margin,
      leverage,
      review: rowType === "standard" && needsReview(row),
      session: (h?.session ?? 0) + 1,
      open: true,
    }));

  const switchToStandard = (efficient: SpotRow, leverage: number) => {
    setType("standard");
    setFilters((f) => ({ ...f, query: "", marketType: "all", watchOnly: false }));
    const standard = data?.rows.find((r) => r.symbol === efficient.symbol);
    if (!standard) {
      setHedge((h) => (h ? { ...h, open: false } : h));
      return;
    }
    setExpanded((s) => new Set(s).add(standard.key));
    setFocusKey(standard.key);
    open(standard, "standard", clampLeverage(leverage, standardMax(standard, amountUsd)));
  };

  const onSort = (key: EarnSortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: FIRST_DIR[key] }));

  const toggle = (key: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const allRows = data ? (type === "standard" ? data.rows : data.efficientRows) : [];
  const empty =
    allRows.length === 0
      ? type === "standard"
        ? "No Phoenix market with a Jupiter token pays shorts right now. When one does, it shows up here."
        : "No Efficient hedge pays shorts with a live quote right now. Try the Standard hedge."
      : filters.watchOnly && watchlist.keys.length === 0
        ? "Nothing on your watchlist yet. Tap the star next to a coin to add it."
        : "No markets match these filters.";

  return (
    <div className="flex flex-col gap-6 max-sm:gap-5">
      <EarnHeader />
      <HedgeTypeCards value={type} onChange={setType} rows={data?.rows ?? []} efficientRows={data?.efficientRows ?? []} amountUsd={amountUsd} />
      <EarnFilters
        value={filters}
        onChange={(next) => setFilters((f) => ({ ...f, ...next }))}
        watchCount={watchlist.keys.length}
        sizeError={size.ok ? null : size.message}
        showMarketType={type === "standard"}
      />
      <section aria-labelledby="opportunities-title" className="flex flex-col gap-3">
        {data ? (
          <>
            <OpportunitiesHeader count={shown.length} holdDays={holdDays} data={data} refreshing={earn.refreshing} onRefresh={earn.refresh} />
            {earn.error && (
              <p role="alert" className="flex items-center gap-2 text-sm text-warning">
                <TriangleAlert aria-hidden="true" className="size-4" />
                {earn.error}
              </p>
            )}
            {stale && (
              <p role="status" className="flex items-center gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-sm">
                <TriangleAlert aria-hidden="true" className="size-4 text-destructive" />
                Prices are out of date. Refresh before hedging.
              </p>
            )}
            {shown.length === 0 ? (
              <EmptyResults>{empty}</EmptyResults>
            ) : (
              <OpportunitiesTable
                rows={shown}
                holdDays={holdDays}
                amountUsd={amountUsd}
                sizeValid={size.ok}
                sort={sort}
                onSort={onSort}
                expanded={expanded}
                onToggle={toggle}
                watched={watchlist.keys}
                onStar={watchlist.toggle}
                activation={activation}
                onHedge={(row) => open(row, type, DEFAULT_LEVERAGE)}
              />
            )}
          </>
        ) : earn.error ? (
          <>
            <h2 id="opportunities-title" className="text-lg font-semibold">
              Hedge opportunities
            </h2>
            <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card p-6 text-center">
              <p className="text-muted-foreground">{earn.error}</p>
              <button
                type="button"
                onClick={earn.refresh}
                disabled={earn.refreshing}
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
      <EarnFooter holdDays={holdDays} solanaLogo={solanaLogo} />

      {hedge && (
        <HedgeDialog
          key={hedge.session}
          row={hedge.row}
          amountUsd={amountUsd}
          holdDays={EXAMPLE_HOLD_DAYS}
          leverage={hedge.leverage}
          margin={hedge.margin}
          review={hedge.review}
          stale={stale}
          open={hedge.open}
          onOpenChange={(o) => setHedge((h) => (h ? { ...h, open: o } : h))}
          onSwitchToStandard={(leverage) => switchToStandard(hedge.row, leverage)}
        />
      )}
    </div>
  );
}
