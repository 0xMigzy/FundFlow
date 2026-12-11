"use client";

import { Fragment } from "react";
import { cn } from "cn";

import { InfoTip } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import { nameList, sortLabel } from "@/components/scan/figures";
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
    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap text-muted-foreground">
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
  const sourceTip = fundingSourceTip(venues);
  return (
    <div className="relative overflow-x-auto rounded-md border max-md:hidden">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">Hedge opportunities, one row per market with its best route, sorted by {sortLabel(sort)}.</caption>
        <thead>
          <tr className="border-b">
            <SortHeader col={cols.market} onSort={onSort} />
            <PlainHeader label="Long venue" tip={sourceTip} />
            <PlainHeader label="Short venue" tip={sourceTip} />
            <SortHeader col={cols.spread} onSort={onSort} tip={SPREAD_TIP} align="right" />
            <SortHeader col={cols.apr} onSort={onSort} tip={GROSS_APR_NOTE} align="right" />
            <SortHeader col={cols.risk} onSort={onSort} tip={RISK_TIP} />
            <th scope="col" className="px-4 py-2 text-right font-medium text-muted-foreground">
              <span className="sr-only">Action</span>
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
                <tr className={cn("border-t align-middle first:border-t-0", open && "bg-muted")}>
                  <td className="max-w-[240px] py-1.5 pr-3 pl-3">
                    <MarketCell market={market} starred={watched.includes(market.asset.key)} onStar={() => onStar(market.asset.key)}>
                      <Warnings warnings={best.warnings} />
                    </MarketCell>
                  </td>
                  <td className="max-w-[220px] px-3 py-1.5">
                    <LegVenue leg={market.legs[best.long]} venues={venues} />
                  </td>
                  <td className="max-w-[220px] px-3 py-1.5">
                    <LegVenue leg={market.legs[best.short]} venues={venues} />
                  </td>
                  <td className="px-3 py-1.5 text-right whitespace-nowrap">
                    <SignedRate value={best.spread8h} decimals={RATE_DECIMALS} />
                  </td>
                  <td className="px-3 py-1.5 text-right whitespace-nowrap">
                    <SignedRate value={best.grossApr} className="font-semibold" />
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    <GradeBadge state={best} labels="risk" />
                  </td>
                  <td className="py-1.5 pr-3 pl-3 text-right whitespace-nowrap">
                    <ViewRoutesButton symbol={market.asset.symbol} expanded={open} controls={id} onToggle={() => onToggle(market.key)} />
                  </td>
                </tr>
                {open && (
                  <tr id={id}>
                    <td colSpan={7} className="border-t px-4 py-4">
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
    <ul aria-label="Hedge opportunities" className="flex flex-col divide-y rounded-md border md:hidden">
      {rows.map((row) => {
        const { market, best } = row;
        const open = expanded.has(market.key);
        const id = detailsId("m", market.key);
        return (
          <li key={market.key} className="flex min-w-0 flex-col gap-2 p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <MarketCell market={market} starred={watched.includes(market.asset.key)} onStar={() => onStar(market.asset.key)} />
              <span className="flex-none whitespace-nowrap">
                <SignedRate value={best.grossApr} className="font-semibold" />
                <span className="text-xs text-muted-foreground"> Gross APR</span>
              </span>
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">Long</dt>
              <dd className="min-w-0">
                <LegVenue leg={market.legs[best.long]} venues={venues} />
              </dd>
              <dt className="text-muted-foreground">Short</dt>
              <dd className="min-w-0">
                <LegVenue leg={market.legs[best.short]} venues={venues} />
              </dd>
              <dt className="text-muted-foreground">Spread / 8h</dt>
              <dd>
                <SignedRate value={best.spread8h} decimals={RATE_DECIMALS} />
              </dd>
              <dt className="text-muted-foreground">Risk</dt>
              <dd>
                <GradeBadge state={best} labels="risk" />
              </dd>
            </dl>
            <Warnings warnings={best.warnings} className="whitespace-normal" />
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
