"use client";

import { useId, useMemo } from "react";
import { Star } from "lucide-react";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { useEarnData } from "@/components/earn/use-earn-data";
import { CarryTable } from "@/components/scan/carry-table";
import { ChoiceMenu, EmptyState, FILTER_ROW, LoadError, MinAprField, RefreshWarning, ResultCount, ToggleChip } from "@/components/scan/controls";
import {
  CARRY_SORT_OPTIONS,
  DEFAULT_CARRY_SORT,
  parseStored,
  parseStringList,
  percentInputText,
  type CarrySort,
} from "@/components/scan/figures";
import { CarrySources, TabStatus } from "@/components/scan/scan-status";
import { useStableOrder } from "@/components/scan/use-stable-order";
import { ScannerSkeleton, SearchField } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { useNow } from "@/components/use-polled-data";
import { useSessionState } from "@/components/use-session-state";
import {
  carryRows,
  DEFAULT_CARRY_FILTERS,
  DEFAULT_SIZE_USD,
  EXAMPLE_HOLD_DAYS,
  SOURCE_EXPECTED_MS,
  stableOrder,
  type CarryCategory,
  type CarryFilters,
  type CarrySortKey,
  type EarnData,
  type SortDir,
} from "@/lib/earn-view";
import { formatInteger, formatUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

const NO_KEYS: readonly string[] = [];
/** "Delayed since" once Phoenix's market data is older than its delayed limit, as on Earn. */
const CARRY_STALE_MS = Math.max(5 * 60_000, 5 * SOURCE_EXPECTED_MS.market);

const CATEGORIES: readonly { value: CarryCategory; label: string }[] = [
  { value: "all", label: "All" },
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
];
const SORT_MENU = CARRY_SORT_OPTIONS.map((o) => ({ value: o.key, label: o.label }));
/** Minimum funding APR presets (fractions). */
const MIN_APR_PRESETS = [0, 0.05, 0.1, 0.2] as const;

const parseFilters = (stored: unknown) => parseStored(stored, DEFAULT_CARRY_FILTERS, { category: ["all", "crypto", "tradfi"] });
const parseSort = (stored: unknown) =>
  parseStored(stored, DEFAULT_CARRY_SORT, {
    key: CARRY_SORT_OPTIONS.map((o) => o.key) as CarrySortKey[],
    dir: ["asc", "desc"] as SortDir[],
  });
const rowKey = (row: SpotRow) => row.key;

/** Cash & carry: Phoenix markets you can short against Jupiter spot, by funding, net return on capital and risk; Earn opens one. */
export function CarryPanel({ initial }: { initial: EarnData | null }) {
  const ids = useId();
  const earn = useEarnData(initial);
  const data = earn.data;
  const [filters, setFilters] = useSessionState<CarryFilters>("scan:carry:filters", DEFAULT_CARRY_FILTERS, parseFilters);
  const [sort, setSort] = useSessionState<CarrySort>("scan:carry:sort", DEFAULT_CARRY_SORT, parseSort);
  const [expandedKeys, setExpandedKeys] = useSessionState<readonly string[]>("scan:carry:expanded", NO_KEYS, parseStringList);
  const expanded = useMemo(() => new Set(expandedKeys), [expandedKeys]);
  const watchlist = useWatchlist();
  const now = useNow(data?.fetchedAt ?? 0);

  const ranked = useMemo(() => (data ? carryRows(data.rows, filters, watchlist.keys, sort) : []), [data, filters, watchlist.keys, sort]);
  // Re-ranked when the user changes sort or filters, or refreshes by hand; polling keeps rows in place.
  const shown = useStableOrder(ranked, JSON.stringify([sort, filters, earn.manualCount]), rowKey, stableOrder);

  const onFilters = (next: Partial<CarryFilters>) => setFilters((f) => ({ ...f, ...next }));
  const toggle = (key: string) => setExpandedKeys((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));

  if (!data) {
    return earn.error ? <LoadError message={earn.error} refreshing={earn.refreshing} onRetry={earn.refresh} /> : <ScannerSkeleton />;
  }

  return (
    <section aria-label="Cash and carry" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <ResultCount shown={formatInteger(shown.length)} total={formatInteger(data.rows.length)} />
        <TabStatus
          sources={<CarrySources freshness={data.freshness} now={now} />}
          fetchedAt={data.fetchedAt}
          now={now}
          staleAfterMs={CARRY_STALE_MS}
          failed={earn.error !== null}
          refreshing={earn.refreshing}
          onRefresh={earn.refresh}
        />
      </div>
      {earn.error !== null && <RefreshWarning fetchedAt={data.fetchedAt} refreshing={earn.refreshing} onRetry={earn.refresh} />}
      <section aria-label="Cash and carry filters" className={FILTER_ROW}>
        <SearchField
          id={`${ids}-search`}
          label="Search markets"
          value={filters.query}
          onChange={(query) => onFilters({ query })}
          placeholder="Search markets"
          className="w-[180px] flex-none rounded-md max-sm:w-[160px] max-sm:basis-auto"
        />
        <Segmented label="Market category" value={filters.category} options={CATEGORIES} onChange={(category) => onFilters({ category })} className="flex-none" />
        <span className="inline-flex flex-none items-center gap-1.5">
          <MinAprField label="Funding APR" value={filters.minApr} onChange={(minApr) => onFilters({ minApr })} presets={MIN_APR_PRESETS} />
          <InfoTip label="About the minimum funding APR">
            Lists only markets whose funding APR (the 7-day average on the short, not a return) is at least this.
          </InfoTip>
        </span>
        <ToggleChip on={filters.watchOnly} onChange={(watchOnly) => onFilters({ watchOnly })} title="Watchlist only">
          <Star aria-hidden="true" className="size-4" fill={filters.watchOnly ? "currentColor" : "none"} />
          Watchlist
          <span className="font-normal text-muted-foreground tabular-nums">{formatInteger(watchlist.keys.length)}</span>
        </ToggleChip>
        <span className="inline-flex flex-none items-center gap-1.5">
          <ToggleChip on={filters.hedgeableOnly} onChange={(hedgeableOnly) => onFilters({ hedgeableOnly })}>
            Hedgeable only
          </ToggleChip>
          <InfoTip label="What hedgeable means">Nothing flags the market right now: its Phoenix book isn&apos;t thin, funding hasn&apos;t flipped in the last day, and its market is open.</InfoTip>
        </span>
        <span className="flex flex-none items-center xl:ml-auto">
          <ChoiceMenu
            label="Sort"
            compact
            value={sort.key}
            options={SORT_MENU}
            onChange={(key) => setSort(CARRY_SORT_OPTIONS.find((o) => o.key === key)!)}
          />
        </span>
      </section>
      {shown.length === 0 ? (
        <CarryEmpty data={data} filters={filters} watched={watchlist.keys} onFilters={onFilters} />
      ) : (
        <CarryTable rows={shown} sort={sort} onSort={setSort} expanded={expanded} onToggle={toggle} watched={watchlist.keys} onStar={watchlist.toggle} />
      )}
      <p className="text-[13px] text-pretty text-muted-foreground">
        Est. Net ROC assumes {formatUsd(DEFAULT_SIZE_USD)} per leg at 1×, Phoenix taker fees plus spread and a Jupiter round trip, over a{" "}
        {formatInteger(EXAMPLE_HOLD_DAYS)}-day example hold.
      </p>
    </section>
  );
}

/** Why no market is listed, with the one change that would list some. */
function CarryEmpty({
  data,
  filters,
  watched,
  onFilters,
}: {
  data: EarnData;
  filters: CarryFilters;
  watched: readonly string[];
  onFilters: (next: Partial<CarryFilters>) => void;
}) {
  if (data.rows.length === 0) {
    return <EmptyState>No Phoenix market can be hedged with a verified Jupiter spot token right now. Markets show up here as soon as one can.</EmptyState>;
  }
  if (filters.watchOnly && watched.length === 0) {
    return (
      <EmptyState action={{ label: "Show all markets", onClick: () => onFilters({ watchOnly: false }) }}>
        Nothing on your watchlist yet. Tap the star next to a market to add it.
      </EmptyState>
    );
  }
  const query = filters.query.trim();
  if (query && carryRows(data.rows, { ...DEFAULT_CARRY_FILTERS, query, minApr: -Infinity }, [], DEFAULT_CARRY_SORT).length === 0) {
    return <EmptyState action={{ label: "Clear search", onClick: () => onFilters({ query: "" }) }}>No market matches “{query}”.</EmptyState>;
  }
  if (filters.minApr > 0 && carryRows(data.rows, { ...filters, minApr: -Infinity }, watched, DEFAULT_CARRY_SORT).length > 0) {
    return (
      <EmptyState action={{ label: "Lower to 0%", onClick: () => onFilters({ minApr: 0 }) }}>
        No market pays at least {percentInputText(filters.minApr)}% funding right now.
      </EmptyState>
    );
  }
  if (filters.watchOnly) {
    return (
      <EmptyState action={{ label: "Show all markets", onClick: () => onFilters({ watchOnly: false }) }}>
        None of your watchlist markets match these filters.
      </EmptyState>
    );
  }
  return (
    <EmptyState action={{ label: "Reset filters", onClick: () => onFilters(DEFAULT_CARRY_FILTERS) }}>
      No markets match these filters.
    </EmptyState>
  );
}
