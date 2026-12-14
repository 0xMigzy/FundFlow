"use client";

import { Fragment } from "react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import { nameList, OUTLIER_LABEL, routeRiskIssues, sortLabel } from "@/components/scan/figures";
import { GROSS_APR_NOTE, RouteDetails } from "@/components/scan/route-details";
import { RATE_DECIMALS, detailsId, LegVenue, marketRowId, SortButton, STICKY_ACTION, ViewRoutesButton, type VenueLookup } from "@/components/scan/route-parts";
import { ROW, TABLE, TD, TH, Tag, TwoLine } from "@/components/market-table";
import { RemoteLogo } from "@/components/remote-logo";
import { formatPercent } from "@/lib/math";
import { isOutlierRoute, type ScanCategory, type ScanRowView, type ScanSortKey } from "@/lib/scan-routes";

const CATEGORY_TAG: Record<ScanCategory, string> = { crypto: "Crypto", stocks: "Stock", commodities: "Commodity" };

const toneOf = (v: number) => (v > 0 ? ("text-positive" as const) : v < 0 ? ("text-destructive" as const) : undefined);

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
};

const SPREAD_TIP =
  "Short leg's funding minus the long leg's, each converted to an 8-hour rate (rate per interval ÷ interval hours × 8). Positive means the short earns more than the long pays.";
const RISK_TIP =
  "FundFlow rates risk from checks on both legs: funding persistence and volatility, open interest, liquidity, price basis, market hours, data freshness and history. Open interest, volume, bid-ask spreads and prices come from CoinGecko. Until a route has 7 days of hourly history, it shows Collecting history. Lower risk means fewer warning signs. It never means no risk.";

/** Where the venue columns' funding rates come from right now: the venues answering from their own APIs, the rest via CoinGecko. */
function fundingSourceTip(venues: VenueLookup): string {
  const own = [...venues.values()].filter((v) => v.source === "venue").map((v) => v.name);
  const basis = "Each rate is converted to 8 hours using its venue's settlement interval.";
  if (own.length === 0) return `Funding via CoinGecko. ${basis}`;
  return `Funding: ${nameList(own)} from ${own.length === 1 ? "its" : "their"} own API${own.length === 1 ? "" : "s"}; other venues via CoinGecko. ${basis}`;
}

type Sortable = { label: string; dir: "asc" | "desc"; active: boolean; next: ScanSortKey };

/** The header's sortable columns and what a click sorts by: Gross APR flips between highest and lowest. */
function sortables(sort: ScanSortKey): Record<"market" | "spread" | "apr" | "risk", Sortable> {
  return {
    market: { label: "Market", dir: "asc", active: sort === "asset", next: "asset" },
    spread: { label: "Funding spread", dir: "desc", active: sort === "spread", next: "spread" },
    apr: {
      label: "Gross APR",
      dir: sort === "aprAsc" ? "asc" : "desc",
      active: sort === "aprDesc" || sort === "aprAsc",
      next: sort === "aprDesc" ? "aprAsc" : "aprDesc",
    },
    risk: { label: "Risk", dir: "asc", active: sort === "risk", next: "risk" },
  };
}

function PlainHeader({ label, tip }: { label: string; tip: string }) {
  return (
    <th scope="col" className={cn(TH, "max-xl:whitespace-normal")}>
      <span className="inline-flex items-center gap-1">
        {label}
        <InfoTip label={`Sources for ${label}`}>{tip}</InfoTip>
      </span>
    </th>
  );
}

function SortHeader({ col, onSort, tip, align = "left" }: { col: Sortable; onSort: (key: ScanSortKey) => void; tip?: string; align?: "left" | "right" }) {
  return (
    <th
      scope="col"
      aria-sort={col.active ? (col.dir === "asc" ? "ascending" : "descending") : undefined}
      className={cn(TH, "max-xl:whitespace-normal", align === "right" && "text-right")}
    >
      <span className={cn("inline-flex items-center gap-1", align === "right" && "flex-row-reverse")}>
        {tip && <InfoTip label={`About ${col.label}`}>{tip}</InfoTip>}
        <SortButton label={col.label} active={col.active} dir={col.dir} onClick={() => onSort(col.next)} />
      </span>
    </th>
  );
}

/** Market, both legs, funding spread, Gross APR, risk and View routes: one line and a grey sub-line per cell, in the shared market-table look (stacked rows on phones). */
export function RouteTable({ rows, venues, sort, onSort, expanded, onToggle, selected, onSelect }: RouteTableProps) {
  const cols = sortables(sort);
  const sourceTip = fundingSourceTip(venues);
  return (
    <div className="relative overflow-x-auto rounded-md border bg-card shadow-sm">
      <table className={TABLE}>
        <caption className="sr-only">Perp to perp routes, one row per market with its best route, sorted by {sortLabel(sort)}.</caption>
        <thead>
          <tr>
            <SortHeader col={cols.market} onSort={onSort} />
            <PlainHeader label="Long venue" tip={sourceTip} />
            <PlainHeader label="Short venue" tip={sourceTip} />
            <SortHeader col={cols.spread} onSort={onSort} tip={SPREAD_TIP} align="right" />
            <SortHeader col={cols.apr} onSort={onSort} tip={GROSS_APR_NOTE} align="right" />
            <SortHeader col={cols.risk} onSort={onSort} tip={RISK_TIP} />
            <th scope="col" className={cn(TH, STICKY_ACTION, "text-right")}>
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
                <tr id={marketRowId(market.key)} className={cn(ROW, "scroll-mt-4", open && "bg-muted/50")}>
                  <td className={cn(TD, "row-full max-w-[280px]")}>
                    <span className="flex min-w-0 items-center gap-2">
                      <RemoteLogo src={market.asset.image} size={24} />
                      <span className="flex items-center gap-x-2 gap-y-0.5 sm:max-xl:flex-col sm:max-xl:items-start">
                        <span className="font-medium whitespace-nowrap" title={market.asset.name}>
                          {market.asset.symbol} PERP
                          <span className="sr-only"> ({market.asset.name})</span>
                        </span>
                        <Tag>{CATEGORY_TAG[market.category]}</Tag>
                      </span>
                    </span>
                  </td>
                  <td data-label="Long venue" className={cn(TD, "max-w-[200px]")}>
                    <LegVenue leg={market.legs[best.long]} venues={venues} />
                  </td>
                  <td data-label="Short venue" className={cn(TD, "max-w-[200px]")}>
                    <LegVenue leg={market.legs[best.short]} venues={venues} />
                  </td>
                  <td data-label="Funding spread" className={cn(TD, "text-right whitespace-nowrap")}>
                    <TwoLine main={formatPercent(best.spread8h, { signed: true, decimals: RATE_DECIMALS })} tone={toneOf(best.spread8h)} sub="per 8h" />
                  </td>
                  <td data-label="Gross APR" className={cn(TD, "text-right whitespace-nowrap")}>
                    <TwoLine
                      main={formatPercent(best.grossApr, { signed: true, decimals: 1 })}
                      tone={toneOf(best.grossApr)}
                      sub="per leg"
                      className="[&>span:first-child]:text-base [&>span:first-child]:font-semibold"
                    />
                    {isOutlierRoute(best) && <span className="block text-xs text-warning">{OUTLIER_LABEL}</span>}
                  </td>
                  <td data-label="Risk" className={cn(TD, "max-w-72 min-w-48 text-pretty xl:min-w-60")}>
                    <GradeBadge state={best} labels="risk" issues={routeRiskIssues(best.warnings)} historyHours={best.persistence?.hours ?? 0} />
                  </td>
                  <td className={cn(TD, STICKY_ACTION, "row-full text-right whitespace-nowrap")}>
                    <ViewRoutesButton symbol={market.asset.symbol} expanded={open} controls={id} onToggle={() => onToggle(market.key)} className="max-sm:w-full" />
                  </td>
                </tr>
                {open && (
                  <tr id={id} className="border-t">
                    <td colSpan={7} className="row-full px-4 py-4">
                      <div className="animate-in duration-200 fade-in slide-in-from-top-1">
                        <RouteDetails row={row} venues={venues} selectedKey={selected[market.key]} onSelect={(routeKey) => onSelect(market.key, routeKey)} idPrefix="d" />
                      </div>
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
