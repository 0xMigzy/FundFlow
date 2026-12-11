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

type Prepared = { row: SpotRow; lines: CheckLine[]; warnings: string[]; earns: string; perDay: string; paysBack: string; tone: string | undefined };

type Column = { id: string; label: string; numeric: boolean; sort?: EarnSortKey; tip?: string };

const COLUMNS: Column[] = [
  { id: "token", label: "Token", numeric: false, sort: "asset" },
  {
    id: "earns",
    label: "Earns/yr",
    numeric: true,
    sort: "roc",
    tip: `Net return a year on everything deposited (the spot plus USDC margin, 1×), after trading fees, for an example ${formatInteger(EXAMPLE_HOLD_DAYS)}-day hold. Funding from Phoenix, fees from Jupiter quotes and Phoenix. At today's rate, not guaranteed.`,
  },
  {
    id: "perDay",
    label: "Per $1,000/day",
    numeric: true,
    tip: "What each $1,000 deposited (the spot plus margin) earns a day at today's rate, after fees: Earns/yr ÷ 365 × $1,000.",
  },
  {
    id: "paysBack",
    label: "Pays back in",
    numeric: true,
    sort: "breakEven",
    tip: "How long funding at today's rate takes to pay back the fees to open and close.",
  },
  {
    id: "checks",
    label: "Checks",
    numeric: false,
    tip: `Market checks from CoinGecko for a ${formatUsdFine(DEFAULT_SIZE_USD)} position: other venues paying too, exit liquidity, entry basis and, for a tokenised stock, its peg. They re-run live when you open Earn.`,
  },
  { id: "risk", label: "Risk", numeric: false, sort: "risk", tip: "From FundFlow's market checks. Low risk means fewer warning signs, never no risk." },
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
 * Every market the server lists: a plain table from 768px, a plain list below it.
 * Every figure is per $1,000 deposited or a rate, at 1×; the checks are run at DEFAULT_SIZE_USD.
 * A negative 7-day example is shown as it is.
 */
export function HedgeTable({
  rows,
  sort,
  onSort,
  watched,
  onStar,
  activation,
  onEarn,
}: {
  rows: readonly SpotRow[];
  sort: EarnSort;
  onSort: (key: EarnSortKey) => void;
  watched: readonly string[];
  onStar: (assetKey: string) => void;
  activation: Activation;
  onEarn: (row: SpotRow) => void;
}) {
  const prepared = useMemo<Prepared[]>(
    () =>
      rows.map((row) => {
        const lines = checkLinesFor(row, checksFor(row, DEFAULT_SIZE_USD));
        const roc = rowEstimates(row, DEFAULT_SIZE_USD, EXAMPLE_HOLD_DAYS).returnOnCapital;
        return {
          row,
          lines,
          warnings: criticalWarnings(row),
          earns: roc === null ? "—" : formatPercent(roc),
          perDay: roc === null ? "—" : formatUsdFine(perThousandPerDayUsd(roc)),
          paysBack: breakEvenLabel(row),
          tone: roc === null || roc === 0 ? undefined : roc < 0 ? "text-destructive" : "text-positive",
        };
      }),
    [rows]
  );
  const sortedBy = COLUMNS.find((c) => c.sort === sort.key)?.label;

  return (
    <>
      <div className="overflow-x-auto rounded-md border max-md:hidden">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">
            Markets to earn on
            {sortedBy ? `, sorted by ${sortedBy} ${sort.dir === "asc" ? "ascending" : "descending"}` : ""}.
          </caption>
          <thead>
            <tr className="border-b text-muted-foreground">
              {COLUMNS.map((col) => (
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
                <td className={cn("px-3 py-2.5 text-right font-medium whitespace-nowrap tabular-nums", p.tone)}>{p.earns}</td>
                <td className={cn("px-3 py-2.5 text-right whitespace-nowrap tabular-nums", p.tone)}>{p.perDay}</td>
                <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{p.paysBack}</td>
                <td className="px-3 py-2.5">
                  <ChecksCell lines={p.lines} />
                </td>
                <td className="px-3 py-2.5 whitespace-nowrap">
                  <GradeBadge state={p.row} labels="risk" />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <RowAction row={p.row} activation={activation} onEarn={() => onEarn(p.row)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul aria-label="Markets to earn on" className="divide-y rounded-md border md:hidden">
        {prepared.map((p) => (
          <li key={p.row.key} className="flex flex-col gap-2.5 p-3">
            <div className="flex items-start justify-between gap-2">
              <TokenCell row={p.row} warnings={p.warnings} starred={watched.includes(p.row.asset.key)} onStar={() => onStar(p.row.asset.key)} />
              <GradeBadge state={p.row} labels="risk" />
            </div>
            <dl className="grid grid-cols-3 gap-2 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Earns/yr</dt>
                <dd className={cn("font-medium tabular-nums", p.tone)}>{p.earns}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Per $1,000/day</dt>
                <dd className={cn("tabular-nums", p.tone)}>{p.perDay}</dd>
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
              <RowAction row={p.row} activation={activation} onEarn={() => onEarn(p.row)} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
