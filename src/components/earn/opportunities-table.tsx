"use client";

import { Fragment, useMemo } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cn } from "cn";

import { checkLinesFor, checksFor } from "@/components/earn/figures";
import { OpportunityDetails } from "@/components/earn/opportunity-details";
import { AssetCell, criticalWarnings, InfoTip, RowActions, SignedPercent } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import type { CheckLine } from "@/components/scanner/check-list";
import { breakEvenLabel, holdExample, rowEstimates, type EarnSortKey, type SortDir } from "@/lib/earn-view";
import { formatInteger } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

export type EarnSort = { key: EarnSortKey; dir: SortDir };

type Prepared = { row: SpotRow; lines: CheckLine[]; warnings: string[]; roc: number | null; breakEven: string; example: string };

type TableProps = {
  rows: readonly SpotRow[];
  holdDays: number;
  amountUsd: number;
  sizeValid: boolean;
  sort: EarnSort;
  onSort: (key: EarnSortKey) => void;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  watched: readonly string[];
  onStar: (assetKey: string) => void;
  activation: Activation;
  onHedge: (row: SpotRow) => void;
};

const COLUMNS: { key: EarnSortKey; label: string; numeric: boolean; tip?: (holdDays: number) => string }[] = [
  { key: "asset", label: "Asset", numeric: false },
  {
    key: "roc",
    label: "Net ROC",
    numeric: true,
    tip: (d) =>
      `Net return on capital: what the hedge would earn a year on everything it ties up, after trading fees, for an example ${formatInteger(d)}-day hold (you can close any time). Estimates at today's rate, not guaranteed.`,
  },
  {
    key: "funding",
    label: "Funding APR",
    numeric: true,
    tip: () => "Phoenix's current funding rate for shorts, annualised on the position size, before fees and capital. Net ROC is what's left after both.",
  },
  {
    key: "breakEven",
    label: "Break-even",
    numeric: true,
    tip: () => "How long funding (and staking) at today's rate takes to pay back the fees to open and close.",
  },
  { key: "risk", label: "Risk", numeric: false, tip: () => "From FundFlow's market checks. Low risk means fewer warning signs, never no risk." },
];

const detailsId = (prefix: string, key: string) => `${prefix}-details-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

function SortButton({ col, sort, onSort }: { col: (typeof COLUMNS)[number]; sort: EarnSort; onSort: (key: EarnSortKey) => void }) {
  const active = sort.key === col.key;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(col.key)}
      className={cn(
        "inline-flex min-h-8 items-center gap-1 rounded-md px-1 font-medium hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        active ? "text-foreground" : "text-muted-foreground"
      )}
    >
      {col.label}
      <Icon aria-hidden="true" className={cn("size-3.5", !active && "opacity-50")} />
    </button>
  );
}

/** Desktop: a sortable table with expandable rows. Phones: the same rows as compact expandable cards. */
export function OpportunitiesTable(props: TableProps) {
  const { rows, holdDays, amountUsd } = props;
  const prepared = useMemo<Prepared[]>(
    () =>
      rows.map((row) => {
        const lines = checkLinesFor(row, checksFor(row, amountUsd));
        const e = rowEstimates(row, amountUsd, holdDays);
        return {
          row,
          lines,
          warnings: criticalWarnings(row, lines),
          roc: e.returnOnCapital,
          breakEven: breakEvenLabel(row),
          example: holdExample({ holdDays, ...e, breakEvenDays: row.breakEvenDays }),
        };
      }),
    [rows, amountUsd, holdDays]
  );
  return (
    <>
      <DesktopTable {...props} prepared={prepared} />
      <MobileCards {...props} prepared={prepared} />
    </>
  );
}

function DesktopTable({ prepared, holdDays, amountUsd, sizeValid, sort, onSort, expanded, onToggle, watched, onStar, activation, onHedge }: TableProps & { prepared: Prepared[] }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card max-md:hidden">
      <table className="w-full border-collapse text-[15px]">
        <caption className="sr-only">
          Hedge opportunities, sorted by {COLUMNS.find((c) => c.key === sort.key)?.label} {sort.dir === "asc" ? "ascending" : "descending"}. Net ROC assumes a{" "}
          {formatInteger(holdDays)}-day hold.
        </caption>
        <thead>
          <tr className="border-b bg-muted/40 text-sm">
            {COLUMNS.map((col) => (
              <th
                key={col.key}
                scope="col"
                aria-sort={sort.key === col.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                className={cn("px-3 py-2 font-medium whitespace-nowrap", col.numeric ? "text-right" : "text-left", col.key === "asset" && "pl-4")}
              >
                <span className="inline-flex items-center gap-1">
                  <SortButton col={col} sort={sort} onSort={onSort} />
                  {col.tip && <InfoTip label={`About ${col.label}`}>{col.tip(holdDays)}</InfoTip>}
                </span>
              </th>
            ))}
            <th scope="col" className="px-4 py-2 text-right font-medium text-muted-foreground">
              Action
            </th>
          </tr>
        </thead>
        <tbody>
          {prepared.map((p) => {
            const open = expanded.has(p.row.key);
            const id = detailsId("d", p.row.key);
            return (
              <Fragment key={p.row.key}>
                <tr className={cn("border-t first:border-t-0", open && "bg-muted/30")}>
                  <td className="pt-2.5 pr-3 pb-1 pl-4">
                    <AssetCell row={p.row} warnings={p.warnings} starred={watched.includes(p.row.asset.key)} onStar={() => onStar(p.row.asset.key)} />
                  </td>
                  <td className="px-3 pt-2.5 pb-1 text-right">
                    <SignedPercent value={p.roc} className="text-base font-semibold" />
                  </td>
                  <td className="px-3 pt-2.5 pb-1 text-right">
                    <SignedPercent value={p.row.apr} className="text-foreground" />
                  </td>
                  <td className="px-3 pt-2.5 pb-1 text-right whitespace-nowrap tabular-nums">{p.breakEven}</td>
                  <td className="px-3 pt-2.5 pb-1">
                    <GradeBadge state={p.row} labels="risk" />
                  </td>
                  <td className="pt-2.5 pr-4 pb-1 pl-3">
                    <RowActions
                      row={p.row}
                      activation={activation}
                      sizeValid={sizeValid}
                      expanded={open}
                      detailsId={id}
                      onHedge={() => onHedge(p.row)}
                      onToggle={() => onToggle(p.row.key)}
                    />
                  </td>
                </tr>
                <tr className={cn(open && "bg-muted/30")}>
                  <td colSpan={6} className="px-4 pb-2.5 text-[13px] text-muted-foreground tabular-nums">
                    {p.example}
                  </td>
                </tr>
                {open && (
                  <tr id={id} className="bg-muted/30">
                    <td colSpan={6} className="border-t border-dashed px-4 py-4">
                      <OpportunityDetails row={p.row} lines={p.lines} amountUsd={amountUsd} holdDays={holdDays} />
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

function MobileCards({ prepared, holdDays, amountUsd, sizeValid, sort, onSort, expanded, onToggle, watched, onStar, activation, onHedge }: TableProps & { prepared: Prepared[] }) {
  return (
    <div className="flex flex-col gap-2 md:hidden">
      <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
        <label className="flex items-center gap-2">
          Sort by
          <select
            value={sort.key}
            onChange={(e) => onSort(e.target.value as EarnSortKey)}
            className="min-h-11 rounded-lg border border-input bg-card px-2 text-foreground"
          >
            {COLUMNS.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => onSort(sort.key)}
          aria-label={`Sorted ${sort.dir === "asc" ? "ascending" : "descending"}; reverse`}
          className="inline-flex size-11 items-center justify-center rounded-lg border border-input bg-card text-foreground"
        >
          {sort.dir === "asc" ? <ArrowUp aria-hidden="true" className="size-4" /> : <ArrowDown aria-hidden="true" className="size-4" />}
        </button>
      </div>
      <ul aria-label="Hedge opportunities" className="flex flex-col gap-2">
        {prepared.map((p) => {
          const open = expanded.has(p.row.key);
          const id = detailsId("m", p.row.key);
          return (
            <li key={p.row.key} className="flex flex-col gap-3 rounded-xl border bg-card p-3">
              <div className="flex items-start justify-between gap-2">
                <AssetCell row={p.row} warnings={p.warnings} starred={watched.includes(p.row.asset.key)} onStar={() => onStar(p.row.asset.key)} />
                <GradeBadge state={p.row} labels="risk" />
              </div>
              <dl className="grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Net ROC</dt>
                  <dd>
                    <SignedPercent value={p.roc} className="font-semibold" />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Funding APR</dt>
                  <dd>
                    <SignedPercent value={p.row.apr} className="text-foreground" />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Break-even</dt>
                  <dd className="tabular-nums">{p.breakEven}</dd>
                </div>
              </dl>
              <p className="text-[13px] text-muted-foreground tabular-nums">{p.example}</p>
              <RowActions
                row={p.row}
                activation={activation}
                sizeValid={sizeValid}
                expanded={open}
                detailsId={id}
                onHedge={() => onHedge(p.row)}
                onToggle={() => onToggle(p.row.key)}
              />
              {open && (
                <div id={id} className="border-t pt-3">
                  <OpportunityDetails row={p.row} lines={p.lines} amountUsd={amountUsd} holdDays={holdDays} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
