"use client";

import { useMemo } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cn } from "cn";

import { checkLinesFor, checksFor } from "@/components/earn/figures";
import { ChecksCell, criticalWarnings, InfoTip, RowAction, TokenCell } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import type { CheckLine } from "@/components/scanner/check-list";
import { breakEvenLabel, DEFAULT_SIZE_USD, EXAMPLE_HOLD_DAYS, rowEstimates, type EarnSortKey, type SortDir } from "@/lib/earn-view";
import { formatInteger, formatPercent, formatUsdFine, perThousandPerDayUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

export type EarnSort = { key: EarnSortKey; dir: SortDir };

type Prepared = { row: SpotRow; lines: CheckLine[]; warnings: string[]; earns: string; perDay: string; paysBack: string };

type Column = { id: string; label: string; numeric: boolean; sort?: EarnSortKey; tip?: string; marginOnly?: boolean };

const COLUMNS: Column[] = [
  { id: "token", label: "Token", numeric: false, sort: "asset" },
  {
    id: "margin",
    label: "Margin",
    numeric: false,
    marginOnly: true,
    tip: "The token that backs the short on Phoenix. Phoenix counts it at a haircut, so a little USDC goes in on top.",
  },
  {
    id: "earns",
    label: "Earns/yr",
    numeric: true,
    sort: "roc",
    tip: `Net return a year on everything the hedge ties up, after trading fees, for an example ${formatInteger(EXAMPLE_HOLD_DAYS)}-day hold. Funding from Phoenix, fees from Jupiter quotes and Phoenix. At today's rate, not guaranteed.`,
  },
  {
    id: "perDay",
    label: "Per $1,000/day",
    numeric: true,
    tip: "What each $1,000 deposited (both legs plus margin) earns a day at today's rate, after fees: Earns/yr ÷ 365 × $1,000.",
  },
  {
    id: "paysBack",
    label: "Pays back in",
    numeric: true,
    sort: "breakEven",
    tip: "How long funding (and staking) at today's rate takes to pay back the fees to open and close.",
  },
  { id: "risk", label: "Risk", numeric: false, sort: "risk", tip: "From FundFlow's market checks. Low risk means fewer warning signs, never no risk." },
  {
    id: "checks",
    label: "Checks",
    numeric: false,
    tip: `Market checks from CoinGecko for a ${formatUsdFine(DEFAULT_SIZE_USD)} hedge: other venues paying too, exit liquidity, entry basis and, where it applies, the peg. They re-run live when you open the hedge.`,
  },
];

function SortButton({ label, sortKey, sort, onSort }: { label: string; sortKey: EarnSortKey; sort: EarnSort; onSort: (key: EarnSortKey) => void }) {
  const active = sort.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={cn(
        "inline-flex min-h-8 items-center gap-1 rounded-md px-1 font-medium hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        active ? "text-foreground" : "text-muted-foreground"
      )}
    >
      {label}
      <Icon aria-hidden="true" className={cn("size-3.5", !active && "opacity-50")} />
    </button>
  );
}

/**
 * One hedge type's rows that pay now: a plain table from 768px, a plain list below it.
 * Every figure is per $1,000 deposited or a rate; the checks are run at DEFAULT_SIZE_USD per leg.
 */
export function HedgeTable({
  label,
  rows,
  withMargin,
  sort,
  onSort,
  watched,
  onStar,
  activation,
  onHedge,
}: {
  /** Names the table for screen readers: "Efficient hedges". */
  label: string;
  rows: readonly SpotRow[];
  /** The Margin column, for the Efficient hedge. */
  withMargin: boolean;
  sort: EarnSort;
  onSort: (key: EarnSortKey) => void;
  watched: readonly string[];
  onStar: (assetKey: string) => void;
  activation: Activation;
  onHedge: (row: SpotRow) => void;
}) {
  const prepared = useMemo<Prepared[]>(
    () =>
      rows.map((row) => {
        const lines = checkLinesFor(row, checksFor(row, DEFAULT_SIZE_USD));
        const roc = rowEstimates(row, DEFAULT_SIZE_USD, EXAMPLE_HOLD_DAYS).returnOnCapital;
        return {
          row,
          lines,
          warnings: criticalWarnings(row, lines),
          earns: roc === null ? "—" : formatPercent(roc),
          perDay: roc === null ? "—" : formatUsdFine(perThousandPerDayUsd(roc)),
          paysBack: breakEvenLabel(row),
        };
      }),
    [rows]
  );
  const columns = COLUMNS.filter((c) => withMargin || !c.marginOnly);
  const sortedBy = columns.find((c) => c.sort === sort.key)?.label;

  return (
    <>
      <div className="overflow-x-auto rounded-md border max-md:hidden">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">
            {label}
            {sortedBy ? `, sorted by ${sortedBy} ${sort.dir === "asc" ? "ascending" : "descending"}` : ""}.
          </caption>
          <thead>
            <tr className="border-b text-muted-foreground">
              {columns.map((col) => (
                <th
                  key={col.id}
                  scope="col"
                  aria-sort={col.sort && sort.key === col.sort ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                  className={cn("px-3 py-2 font-medium whitespace-nowrap", col.numeric ? "text-right" : "text-left")}
                >
                  <span className="inline-flex items-center gap-1">
                    {col.sort ? <SortButton label={col.label} sortKey={col.sort} sort={sort} onSort={onSort} /> : <span className="px-1">{col.label}</span>}
                    {col.tip && <InfoTip label={`About ${col.label}`}>{col.tip}</InfoTip>}
                  </span>
                </th>
              ))}
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {prepared.map((p) => (
              <tr key={p.row.key} className="border-t first:border-t-0">
                <td className="py-2.5 pr-3 pl-2">
                  <TokenCell row={p.row} warnings={p.warnings} starred={watched.includes(p.row.asset.key)} onStar={() => onStar(p.row.asset.key)} />
                </td>
                {withMargin && <td className="px-3 py-2.5 whitespace-nowrap">{p.row.margin}</td>}
                <td className="px-3 py-2.5 text-right font-medium whitespace-nowrap tabular-nums">{p.earns}</td>
                <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{p.perDay}</td>
                <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{p.paysBack}</td>
                <td className="px-3 py-2.5 whitespace-nowrap">
                  <GradeBadge state={p.row} labels="risk" />
                </td>
                <td className="px-3 py-2.5">
                  <ChecksCell lines={p.lines} />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <RowAction row={p.row} activation={activation} onHedge={() => onHedge(p.row)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul aria-label={label} className="divide-y rounded-md border md:hidden">
        {prepared.map((p) => (
          <li key={p.row.key} className="flex flex-col gap-2.5 p-3">
            <div className="flex items-start justify-between gap-2">
              <TokenCell row={p.row} warnings={p.warnings} starred={watched.includes(p.row.asset.key)} onStar={() => onStar(p.row.asset.key)} />
              <GradeBadge state={p.row} labels="risk" />
            </div>
            <dl className="grid grid-cols-3 gap-2 text-sm">
              {withMargin && (
                <div className="col-span-3 flex gap-1.5">
                  <dt className="text-muted-foreground">Margin</dt>
                  <dd>{p.row.margin}</dd>
                </div>
              )}
              <div>
                <dt className="text-xs text-muted-foreground">Earns/yr</dt>
                <dd className="font-medium tabular-nums">{p.earns}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Per $1,000/day</dt>
                <dd className="tabular-nums">{p.perDay}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Pays back in</dt>
                <dd className="tabular-nums">{p.paysBack}</dd>
              </div>
            </dl>
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Checks</span>
                <ChecksCell lines={p.lines} />
              </span>
              <RowAction row={p.row} activation={activation} onHedge={() => onHedge(p.row)} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
