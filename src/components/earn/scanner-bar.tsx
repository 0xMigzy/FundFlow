"use client";

import { useId, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { cn } from "cn";

import { checkLinesFor, checksFor, costAt, type HoldDays } from "@/components/earn/figures";
import { ChecksCell } from "@/components/earn/opportunity-parts";
import { MarketCell, ROW, TABLE, TD, TH, TwoLine } from "@/components/market-table";
import { FIELD, SearchField } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
import { earnReturn, HOLD_OPTIONS, fundingBasisLabel, lastingLabel } from "@/lib/earn-view";
import { formatCompactUsd, formatDecimalDays, formatInteger, formatPercent, formatUsdFine, fundingAprFromHourlyRate } from "@/lib/math";
import type { MarketType, SpotRow } from "@/lib/scanner-model";

const PAGE_SIZE = 10;

const MARKET_TYPES: readonly { value: MarketType; label: string }[] = [
  { value: "all", label: "All" },
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
];

const HOLDS = HOLD_OPTIONS.map((d) => ({ value: String(d), label: `${d}d` }));

export type ScannerControls = {
  sizeText: string;
  /** The parsed size; null while the text isn't a valid amount. */
  sizeUsd: number | null;
  hold: HoldDays;
  query: string;
  marketType: MarketType;
};

/** Market scanner: one line when collapsed; the opportunities table, 10 a page, when open. */
export function ScannerBar({
  rows,
  loading,
  controls,
  onControls,
  open,
  onOpenChange,
  selectedKey,
  onSelect,
}: {
  /** Already filtered and sorted (earn-view scannerRows). */
  rows: readonly SpotRow[];
  loading: boolean;
  controls: ScannerControls;
  onControls: (next: Partial<ScannerControls>) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedKey: string | null;
  onSelect: (row: SpotRow) => void;
}) {
  const ids = useId();
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const shown = rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const sizeUsd = controls.sizeUsd ?? 1_000;

  return (
    <section aria-label="Market scanner" className="rounded-lg border bg-card">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${ids}-panel`}
        onClick={() => onOpenChange(!open)}
        className="flex min-h-16 w-full items-center gap-3 rounded-lg px-4 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border">
          <Search className="size-4" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">Market scanner</span>
          <span className="text-[13px] text-muted-foreground">Compare net returns at your size</span>
        </span>
        <span className="ml-auto inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap">
          <span className="max-sm:sr-only">{open ? "Hide markets" : "Browse markets"}</span>
          <ChevronDown aria-hidden="true" className={cn("size-4 motion-safe:transition-transform", open && "rotate-180")} />
        </span>
      </button>

      <div id={`${ids}-panel`} hidden={!open} className="border-t">
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-4">
          <div>
            <h2 className="text-lg font-semibold">Opportunities</h2>
            <p className="text-[13px] text-muted-foreground">Select a market to load it.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
            <SearchField
              id={`${ids}-search`}
              value={controls.query}
              onChange={(query) => onControls({ query })}
              placeholder="Search coins"
              className="w-[160px]"
            />
            <Segmented label="Market type" value={controls.marketType} options={MARKET_TYPES} onChange={(marketType) => onControls({ marketType })} />
            <label htmlFor={`${ids}-size`} className="sr-only">
              Size in USDC
            </label>
            <div className="relative">
              <input
                id={`${ids}-size`}
                inputMode="decimal"
                value={controls.sizeText}
                onChange={(e) => onControls({ sizeText: e.target.value })}
                aria-invalid={controls.sizeUsd === null}
                className={cn(
                  FIELD,
                  "h-9 w-[132px] pr-14 pl-3 tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive max-sm:h-11"
                )}
              />
              <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
                USDC
              </span>
            </div>
            <Segmented label="Hold" value={String(controls.hold)} options={HOLDS} onChange={(v) => onControls({ hold: Number(v) as HoldDays })} />
          </div>
        </div>

        {loading ? (
          <div aria-hidden="true" className="h-[560px] border-t" />
        ) : rows.length === 0 ? (
          <p className="border-t px-4 py-6 text-muted-foreground">No market nets a positive return over 7 days right now{controls.query ? " for this search" : ""}.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead>
                <tr className="border-t">
                  <th className={TH}>Market</th>
                  <th className={TH}>Net APR · {controls.hold}d</th>
                  <th className={TH}>Round-trip cost</th>
                  <th className={TH}>Checks</th>
                  <th className={TH}>Will it last</th>
                  <th className={cn(TH, "text-right")}>Spot liquidity</th>
                  <th className={cn(TH, "text-right")}>24h volume</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => {
                  const net = earnReturn(row, controls.hold).netApr;
                  const cost = costAt(row, sizeUsd);
                  const select = () => onSelect(row);
                  return (
                    <tr
                      key={row.key}
                      tabIndex={0}
                      aria-current={row.key === selectedKey ? "true" : undefined}
                      aria-label={`Load ${row.asset.symbol}`}
                      onClick={select}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                        e.preventDefault();
                        select();
                      }}
                      className={cn(ROW, "cursor-pointer", row.key === selectedKey && "bg-muted/50")}
                    >
                      <td className={cn(TD, "row-full")}>
                        <MarketCell logo={row.asset.image} symbol={row.asset.symbol} name={row.asset.name} tag={row.category} />
                      </td>
                      <td className={TD} data-label={`Net APR · ${controls.hold}d`}>
                        <TwoLine
                          main={<span className="text-lg">{formatPercent(net)}</span>}
                          tone={net < 0 ? "text-destructive" : "text-positive"}
                          sub={`Funding ${formatPercent(fundingAprFromHourlyRate(row.avgHourlyRate))} · ${fundingBasisLabel(row)}`}
                        />
                      </td>
                      <td className={TD} data-label="Round-trip cost">
                        <TwoLine
                          main={formatUsdFine(cost.costUsd)}
                          sub={cost.breakEvenDays === null ? "Not paid back" : `${formatDecimalDays(cost.breakEvenDays, { short: true })} to break even`}
                        />
                      </td>
                      <td className={TD} data-label="Checks">
                        <ChecksCell lines={checkLinesFor(row, checksFor(row, sizeUsd))} />
                      </td>
                      <td className={cn(TD, "whitespace-nowrap")} data-label="Will it last">
                        {lastingLabel(row.lasting)}
                      </td>
                      <td className={cn(TD, "text-right tabular-nums")} data-label="Spot liquidity">
                        {row.spotLiquidityUsd === null ? "—" : formatCompactUsd(row.spotLiquidityUsd)}
                      </td>
                      <td className={cn(TD, "text-right tabular-nums")} data-label="24h volume">
                        {formatCompactUsd(row.volume24hUsd)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pages > 1 && (
          <nav aria-label="Scanner pages" className="flex items-center justify-between gap-3 border-t px-4 py-2 text-sm text-muted-foreground">
            <span className="tabular-nums">
              {formatInteger(current * PAGE_SIZE + 1)}–{formatInteger(Math.min(rows.length, (current + 1) * PAGE_SIZE))} of {formatInteger(rows.length)}
            </span>
            <span className="flex gap-2">
              <PageButton disabled={current === 0} onClick={() => setPage(current - 1)}>
                Previous
              </PageButton>
              <PageButton disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
                Next
              </PageButton>
            </span>
          </nav>
        )}
      </div>
    </section>
  );
}

function PageButton({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-9 items-center rounded-md border px-3 font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 max-sm:min-h-11"
    >
      {children}
    </button>
  );
}
