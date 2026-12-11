"use client";

import { Fragment } from "react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import { nameList, sortLabel } from "@/components/scan/figures";
import { GROSS_APR_NOTE, RouteDetails } from "@/components/scan/route-details";
import { RATE_DECIMALS, detailsId, LegVenue, SortButton, venueOf, ViewRoutesButton, Warnings, type VenueLookup } from "@/components/scan/route-parts";
import { ROW, TABLE, TD, TH, Tag, TwoLine } from "@/components/market-table";
import { RemoteLogo } from "@/components/remote-logo";
import { StarButton } from "@/components/scanner/parts";
import { formatPercent } from "@/lib/math";
import type { ScanCategory, ScanRowView, ScanSortKey } from "@/lib/scan-routes";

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
  watched: readonly string[];
  onStar: (assetKey: string) => void;
};

const SPREAD_TIP =
  "Short leg's funding minus long leg's, each normalised to 8 hours from its venue's own settlement interval (rate per interval ÷ interval hours × 8). Positive: the short is paid more than the long pays.";
const RISK_TIP =
  "From FundFlow's checks on both legs: funding persistence and volatility, open interest, liquidity, price basis, market hours, data freshness and history. Open interest, volume, bid-ask spreads and prices via CoinGecko. Lower risk means fewer warning signs, never no risk.";

/** Where the venue columns' funding rates come from right now: the venues answering from their own APIs, the rest via CoinGecko. */
function fundingSourceTip(venues: VenueLookup): string {
  const own = [...venues.values()].filter((v) => v.source === "venue").map((v) => v.name);
  const basis = "Each rate normalised to 8 hours from its venue's settlement interval.";
  if (own.length === 0) return `Funding via CoinGecko. ${basis}`;
  return `Funding: ${nameList(own)} from ${own.length === 1 ? "its" : "their"} own API${own.length === 1 ? "" : "s"}; other venues via CoinGecko. ${basis}`;
}

type Sortable = { label: string; dir: "asc" | "desc"; active: boolean; next: ScanSortKey };

/** The header's sortable columns and what a click sorts by: Gross APR flips between highest and lowest. */
function sortables(sort: ScanSortKey): Record<"market" | "spread" | "apr" | "risk", Sortable> {
  return {
    market: { label: "Market", dir: "asc", active: sort === "asset", next: "asset" },
    spread: { label: "Spread / 8h", dir: "desc", active: sort === "spread", next: "spread" },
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
    <th scope="col" className={TH}>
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
      className={cn(TH, align === "right" && "text-right")}
    >
      <span className={cn("inline-flex items-center gap-1", align === "right" && "flex-row-reverse")}>
        {tip && <InfoTip label={`About ${col.label}`}>{tip}</InfoTip>}
        <SortButton label={col.label} active={col.active} dir={col.dir} onClick={() => onSort(col.next)} />
      </span>
    </th>
  );
}

/** Market, spread, Gross APR, both legs, risk and View routes: one line and a grey sub-line per cell, in the shared market-table look (stacked rows on phones). */
export function RouteTable({ rows, venues, sort, onSort, expanded, onToggle, selected, onSelect, watched, onStar }: RouteTableProps) {
  const cols = sortables(sort);
  const sourceTip = fundingSourceTip(venues);
  return (
    <div className="relative overflow-x-auto rounded-md border">
      <table className={TABLE}>
        <caption className="sr-only">Hedge opportunities, one row per market with its best route, sorted by {sortLabel(sort)}.</caption>
        <thead>
          <tr>
            <SortHeader col={cols.market} onSort={onSort} />
            <SortHeader col={cols.spread} onSort={onSort} tip={SPREAD_TIP} align="right" />
            <SortHeader col={cols.apr} onSort={onSort} tip={GROSS_APR_NOTE} align="right" />
            <PlainHeader label="Long venue" tip={sourceTip} />
            <PlainHeader label="Short venue" tip={sourceTip} />
            <SortHeader col={cols.risk} onSort={onSort} tip={RISK_TIP} />
            <th scope="col" className={cn(TH, "text-right")}>
              <span className="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const { market, best } = row;
            const open = expanded.has(market.key);
            const id = detailsId("d", market.key);
            const long = venueOf(venues, market.legs[best.long].venueId).name;
            const short = venueOf(venues, market.legs[best.short].venueId).name;
            return (
              <Fragment key={market.key}>
                <tr className={cn(ROW, open && "bg-muted/50")}>
                  <td className={cn(TD, "row-full max-w-[280px]")}>
                    <span className="flex min-w-0 items-center gap-1">
                      <StarButton starred={watched.includes(market.asset.key)} symbol={market.asset.symbol} onToggle={() => onStar(market.asset.key)} />
                      <span className="flex min-w-0 flex-col">
                        <span className="flex min-w-0 items-center gap-2">
                          <RemoteLogo src={market.asset.image} size={24} />
                          <span className="font-medium whitespace-nowrap" title={market.asset.name}>
                            {market.asset.symbol} PERP
                            <span className="sr-only"> ({market.asset.name})</span>
                          </span>
                          <Tag>{CATEGORY_TAG[market.category]}</Tag>
                        </span>
                        <Warnings warnings={best.warnings} className="pl-8" />
                      </span>
                    </span>
                  </td>
                  <td data-label="Spread / 8h" className={cn(TD, "text-right whitespace-nowrap")}>
                    <TwoLine
                      main={formatPercent(best.spread8h, { signed: true, decimals: RATE_DECIMALS })}
                      tone={toneOf(best.spread8h)}
                      sub={
                        <>
                          {long} → {short}
                        </>
                      }
                    />
                  </td>
                  <td data-label="Gross APR" className={cn(TD, "text-right whitespace-nowrap")}>
                    <TwoLine main={formatPercent(best.grossApr, { signed: true, decimals: 1 })} tone={toneOf(best.grossApr)} sub="per leg" className="[&>span:first-child]:text-base [&>span:first-child]:font-semibold" />
                  </td>
                  <td data-label="Long venue" className={cn(TD, "max-w-[200px]")}>
                    <LegVenue leg={market.legs[best.long]} venues={venues} />
                  </td>
                  <td data-label="Short venue" className={cn(TD, "max-w-[200px]")}>
                    <LegVenue leg={market.legs[best.short]} venues={venues} />
                  </td>
                  <td data-label="Risk" className={cn(TD, "whitespace-nowrap")}>
                    <GradeBadge state={best} labels="risk" />
                  </td>
                  <td className={cn(TD, "row-full text-right whitespace-nowrap")}>
                    <ViewRoutesButton symbol={market.asset.symbol} expanded={open} controls={id} onToggle={() => onToggle(market.key)} className="max-sm:w-full" />
                  </td>
                </tr>
                {open && (
                  <tr id={id} className="border-t">
                    <td colSpan={7} className="row-full px-4 py-4">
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
