"use client";

import { useMemo, useState } from "react";
import Link from "next/link";

import { EarnFilters, type EarnFilterState } from "@/components/earn/earn-filters";
import { EarnHeader } from "@/components/earn/earn-header";
import { EarnStatus } from "@/components/earn/earn-status";
import { clampLeverage, needsReview, standardMax } from "@/components/earn/figures";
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
  openNow,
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

/** Earn: the hedges that pay after fees right now, Efficient then Standard, refreshed in the background. */
export function EarnView({ initial, initialQuery }: { initial: EarnData | null; initialQuery: string }) {
  const earn = useEarnData(initial);
  const [filters, setFilters] = useState<EarnFilterState>({
    query: initialQuery,
    marketType: initialQuery ? "all" : "crypto",
    watchOnly: false,
  });
  const [sort, setSort] = useState<EarnSort>(DEFAULT_SORT);
  const [hedge, setHedge] = useState<Hedge | null>(null);
  const watchlist = useWatchlist();
  const activation = usePhoenixActivation();
  const data = earn.data;
  const now = useNow(data?.fetchedAt ?? 0);

  const tables = useMemo(() => {
    const f = { query: filters.query, marketType: filters.marketType, watchlist: filters.watchOnly ? watchlist.keys : null };
    const efficient = filterRows(data?.efficientRows ?? [], f);
    const standard = filterRows(data?.rows ?? [], f);
    return {
      efficient: { matched: efficient.length, ...openNow(efficient, EXAMPLE_HOLD_DAYS) },
      standard: { matched: standard.length, ...openNow(standard, EXAMPLE_HOLD_DAYS) },
    };
  }, [data, filters.query, filters.marketType, filters.watchOnly, watchlist.keys]);

  const signature = JSON.stringify([sort, filters, earn.manualCount]);
  const efficientRows = useStableSort(tables.efficient.open, sort, signature);
  const standardRows = useStableSort(tables.standard.open, sort, signature);

  // Signing waits on Phoenix's funding and prices only. Stored Jupiter quotes just price the table's fee estimates: every
  // build fetches a fresh Jupiter route and Phoenix price, and simulates again before the wallet opens (src/lib/hedge.ts).
  const stale = data !== null && freshnessBySource(data.freshness, now).market === "stale";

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
    const standard = data?.rows.find((r) => r.symbol === efficient.symbol);
    if (!standard) {
      setHedge((h) => (h ? { ...h, open: false } : h));
      return;
    }
    open(standard, "standard", clampLeverage(leverage, standardMax(standard, DEFAULT_SIZE_USD)));
  };

  const onSort = (key: EarnSortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: FIRST_DIR[key] }));

  const noMatch =
    filters.watchOnly && watchlist.keys.length === 0 ? "Nothing on your watchlist yet. Tap the star next to a coin to add it." : "No markets match these filters.";
  const table = { sort, onSort, watched: watchlist.keys, onStar: watchlist.toggle, activation };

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
          <HedgeSection
            id="efficient-title"
            title="Efficient hedge"
            text="Buy a margin token on Jupiter and use it as Phoenix margin for the short, so the hedge ties up less capital."
            rows={efficientRows}
            notPaying={tables.efficient.notPaying}
            empty={
              data.efficientRows.length === 0
                ? "No Efficient hedge has a live quote right now."
                : tables.efficient.matched === 0
                  ? noMatch
                  : "No Efficient hedge pays after fees right now."
            }
          >
            <HedgeTable label="Efficient hedges" rows={efficientRows} withMargin {...table} onHedge={(row) => open(row, "efficient", DEFAULT_LEVERAGE)} />
          </HedgeSection>
          <HedgeSection
            id="standard-title"
            title="Standard hedge"
            text="Buy the coin on Jupiter and short it on Phoenix, with USDC as margin."
            rows={standardRows}
            notPaying={tables.standard.notPaying}
            empty={
              data.rows.length === 0
                ? "No Phoenix market with a Jupiter token pays shorts right now."
                : tables.standard.matched === 0
                  ? noMatch
                  : "No Standard hedge pays after fees right now."
            }
          >
            <HedgeTable label="Standard hedges" rows={standardRows} withMargin={false} {...table} onHedge={(row) => open(row, "standard", DEFAULT_LEVERAGE)} />
          </HedgeSection>
          <p className="text-sm text-muted-foreground">
            Earns/yr is net of fees for a {formatInteger(EXAMPLE_HOLD_DAYS)}-day example hold. Funding changes hourly.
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

      {hedge && (
        <HedgeDialog
          key={hedge.session}
          row={hedge.row}
          amountUsd={DEFAULT_SIZE_USD}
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

/** A hedge type's heading and sentence, its table (or why it's empty), and the markets left to Scan. */
function HedgeSection({
  id,
  title,
  text,
  rows,
  notPaying,
  empty,
  children,
}: {
  id: string;
  title: string;
  text: string;
  rows: readonly SpotRow[];
  notPaying: number;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      <p className="text-sm text-pretty text-muted-foreground">{text}</p>
      {rows.length === 0 ? <p className="py-2">{empty}</p> : children}
      {notPaying > 0 && (
        <p className="text-sm text-muted-foreground">
          {formatInteger(notPaying)} more {notPaying === 1 ? "market doesn't" : "markets don't"} pay after fees right now:{" "}
          <Link href="/scan" className="font-medium text-foreground underline underline-offset-4 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
            see Scan
          </Link>
        </p>
      )}
    </section>
  );
}
