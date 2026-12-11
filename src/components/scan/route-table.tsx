"use client";

import { Fragment } from "react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import { sortLabel } from "@/components/scan/figures";
import { GROSS_APR_NOTE, RouteDetails } from "@/components/scan/route-details";
import {
  detailsId,
  LegVenue,
  MarketCell,
  RATE_DECIMALS,
  SignedRate,
  SortButton,
  ViewRoutesButton,
  Warnings,
  type VenueLookup,
} from "@/components/scan/route-parts";
import type { ScanRowView, ScanSortKey } from "@/lib/scan-routes";

export type RouteTableProps = {
  rows: readonly ScanRowView[];
  venues: VenueLookup;
  sort: ScanSortKey;
  onSort: (key: ScanSortKey) => void;
  /** Expanded market keys. */
  expanded: ReadonlySet<string>;
  onToggle: (marketKey: string) => void;
  /** The route chosen in each market's details, by market key; the best route otherwise. */
  selected: Readonly<Record<string, string>>;
  onSelect: (marketKey: string, routeKey: string) => void;
  watched: readonly string[];
  onStar: (assetKey: string) => void;
};

const SPREAD_TIP =
  "Short leg's funding minus long leg's, each normalised to 8 hours from its venue's own settlement interval (rate per interval ÷ interval hours × 8). Positive: the short is paid more than the long pays.";
const RISK_TIP =
  "From FundFlow's checks on both legs: funding persistence and volatility, open interest, liquidity, price basis, market hours, data freshness and history. Lower risk means fewer warning signs, never no risk.";

type Sortable = { label: string; dir: "asc" | "desc"; active: boolean; next: ScanSortKey };

/** The header's sortable columns and what a click sorts by: Gross APR flips between highest and lowest. */
function sortables(sort: ScanSortKey): Record<"market" | "spread" | "apr" | "risk", Sortable> {
  return {
    market: { label: "Market", dir: "asc", active: sort === "asset", next: "asset" },
    spread: { label: "Funding spread / 8h", dir: "desc", active: sort === "spread", next: "spread" },
    apr: {
      label: "Gross APR",
      dir: sort === "aprAsc" ? "asc" : "desc",
      active: sort === "aprDesc" || sort === "aprAsc",
      next: sort === "aprDesc" ? "aprAsc" : "aprDesc",
    },
    risk: { label: "Risk", dir: "asc", active: sort === "risk", next: "risk" },
  };
}

function SortHeader({ col, onSort, tip, align = "left" }: { col: Sortable; onSort: (key: ScanSortKey) => void; tip?: string; align?: "left" | "right" }) {
  return (
    <th
      scope="col"
      aria-sort={col.active ? (col.dir === "asc" ? "ascending" : "descending") : undefined}
      className={cn("px-3 py-2 font-medium whitespace-nowrap", align === "right" ? "text-right" : "text-left")}
    >
      <span className={cn("inline-flex items-center gap-1", align === "right" && "flex-row-reverse")}>
        {tip && <InfoTip label={`About ${col.label}`}>{tip}</InfoTip>}
        <SortButton label={col.label} active={col.active} dir={col.dir} onClick={() => onSort(col.next)} />
      </span>
    </th>
  );
}

/** Desktop: the 7-column table with expandable rows. Phones: the same rows as compact expandable cards. */
export function RouteTable(props: RouteTableProps) {
  return (
    <>
      <DesktopTable {...props} />
      <MobileCards {...props} />
    </>
  );
}

function DesktopTable({ rows, venues, sort, onSort, expanded, onToggle, selected, onSelect, watched, onStar }: RouteTableProps) {
  const cols = sortables(sort);
  return (
    <div className="overflow-x-auto rounded-xl border bg-card max-md:hidden">
      <table className="w-full border-collapse text-[15px]">
        <caption className="sr-only">Hedge opportunities, one row per market with its best route, sorted by {sortLabel(sort)}.</caption>
        <thead>
          <tr className="border-b bg-muted/40 text-sm">
            <SortHeader col={cols.market} onSort={onSort} />
            <th scope="col" className="px-3 py-2 text-left font-medium text-muted-foreground">
              Long venue
            </th>
            <th scope="col" className="px-3 py-2 text-left font-medium text-muted-foreground">
              Short venue
            </th>
            <SortHeader col={cols.spread} onSort={onSort} tip={SPREAD_TIP} align="right" />
            <SortHeader col={cols.apr} onSort={onSort} tip={GROSS_APR_NOTE} align="right" />
            <SortHeader col={cols.risk} onSort={onSort} tip={RISK_TIP} />
            <th scope="col" className="px-4 py-2 text-right font-medium text-muted-foreground">
              Action
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const { market, best } = row;
            const open = expanded.has(market.key);
            const id = detailsId("d", market.key);
            return (
              <Fragment key={market.key}>
                <tr className={cn("border-t align-top first:border-t-0 hover:bg-muted/20", open && "bg-muted/30 hover:bg-muted/30")}>
                  <td className="min-w-[180px] py-3 pr-3 pl-4">
                    <MarketCell market={market} starred={watched.includes(market.asset.key)} onStar={() => onStar(market.asset.key)}>
                      <Warnings warnings={best.warnings} className="mt-1" />
                    </MarketCell>
                  </td>
                  <td className="px-3 py-3">
                    <LegVenue leg={market.legs[best.long]} venues={venues} compact />
                  </td>
                  <td className="px-3 py-3">
                    <LegVenue leg={market.legs[best.short]} venues={venues} compact />
                  </td>
                  <td className="px-3 py-3 text-right">
                    <SignedRate value={best.spread8h} decimals={RATE_DECIMALS} />
                  </td>
                  <td className="px-3 py-3 text-right">
                    <SignedRate value={best.grossApr} className="text-base font-semibold" />
                    <span className="block text-xs text-muted-foreground">per leg</span>
                  </td>
                  <td className="px-3 py-3">
                    <GradeBadge state={best} labels="risk" />
                  </td>
                  <td className="py-3 pr-4 pl-3 text-right whitespace-nowrap">
                    <ViewRoutesButton symbol={market.asset.symbol} expanded={open} controls={id} onToggle={() => onToggle(market.key)} />
                  </td>
                </tr>
                {open && (
                  <tr id={id} className="bg-muted/30">
                    <td colSpan={7} className="border-t border-dashed px-4 py-4">
                      <RouteDetails
                        row={row}
                        venues={venues}
                        selectedKey={selected[market.key]}
                        onSelect={(routeKey) => onSelect(market.key, routeKey)}
                        idPrefix="d"
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MobileCards({ rows, venues, expanded, onToggle, selected, onSelect, watched, onStar }: RouteTableProps) {
  return (
    <ul aria-label="Hedge opportunities" className="flex flex-col gap-2 md:hidden">
      {rows.map((row) => {
        const { market, best } = row;
        const open = expanded.has(market.key);
        const id = detailsId("m", market.key);
        return (
          <li key={market.key} className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3">
            <div className="flex items-start justify-between gap-2">
              <MarketCell market={market} starred={watched.includes(market.asset.key)} onStar={() => onStar(market.asset.key)} />
              <div className="flex-none text-right">
                <SignedRate value={best.grossApr} className="text-lg font-semibold" />
                <span className="block text-xs text-muted-foreground">Gross APR, per leg</span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="min-w-0 rounded-lg border bg-muted/30 p-2">
                <p className="mb-1 text-xs text-muted-foreground">Long</p>
                <LegVenue leg={market.legs[best.long]} venues={venues} compact />
              </div>
              <div className="min-w-0 rounded-lg border bg-muted/30 p-2">
                <p className="mb-1 text-xs text-muted-foreground">Short</p>
                <LegVenue leg={market.legs[best.short]} venues={venues} compact />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                <span className="text-xs text-muted-foreground">Spread </span>
                <SignedRate value={best.spread8h} decimals={RATE_DECIMALS} />
                <span className="text-xs text-muted-foreground"> / 8h</span>
              </span>
              <GradeBadge state={best} labels="risk" />
            </div>
            <Warnings warnings={best.warnings} />
            <ViewRoutesButton symbol={market.asset.symbol} expanded={open} controls={id} onToggle={() => onToggle(market.key)} className="w-full" />
            {open && (
              <div id={id} className="min-w-0 border-t pt-3">
                <RouteDetails
                  row={row}
                  venues={venues}
                  selectedKey={selected[market.key]}
                  onSelect={(routeKey) => onSelect(market.key, routeKey)}
                  idPrefix="m"
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
