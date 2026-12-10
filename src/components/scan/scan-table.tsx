"use client";

import { useId, useMemo, useState } from "react";
import Link from "next/link";
import { Check, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { GradeBadge } from "@/components/grade-badge";
import { RemoteLogo } from "@/components/remote-logo";
import { LastingTag } from "@/components/scanner/lasting-tag";
import { DataDelayed, EmptyResults, FIELD, FLAG_LABEL, SearchField, TD, TH, TradeLink } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
import { Badge } from "@/components/ui/badge";
import { formatCompactUsd, formatInteger, formatPercent } from "@/lib/math";
import { filterScanRows, sortScanRows, type ScanKindFilter, type ScanRow, type SortDirection } from "@/lib/scan";

const KINDS = [
  { value: "all", label: "All" },
  { value: "crypto", label: "Crypto" },
  { value: "stocks", label: "Stocks" },
  { value: "commodities", label: "Commodities" },
] as const;

const SORTS = [
  { value: "desc", label: "Highest APR" },
  { value: "asc", label: "Lowest APR" },
] as const;

/** Under a CoinGecko-sourced column's header; on phones the cell label carries it. */
function Via() {
  return <span className="block text-xs font-normal text-muted-foreground">via CoinGecko</span>;
}

const NO_FIGURE = <span aria-label="No figure">—</span>;

function MarketCell({ row }: { row: ScanRow }) {
  return (
    <div className="flex items-center gap-2.5">
      <RemoteLogo src={row.asset.image} size={24} />
      <div className="min-w-0">
        <div className="font-semibold">{row.asset.symbol}</div>
        <div className="text-xs text-muted-foreground">{row.asset.name}</div>
        {row.flags.map((f) => (
          <div key={f} className="mt-0.5 flex items-center gap-1 text-xs whitespace-nowrap text-warning">
            <TriangleAlert aria-hidden="true" className="size-3" strokeWidth={2.5} />
            <span>
              <span className="sr-only">Warning: </span>
              {FLAG_LABEL[f]}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function HedgeableToggle({ on, count, onChange }: { on: boolean; count: number; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={cn(FIELD, "inline-flex items-center gap-1.5 px-3 text-sm font-medium", on && "bg-muted")}
    >
      <Check aria-hidden="true" className={cn("size-[15px]", !on && "text-muted-foreground")} />
      Hedgeable only <span className="font-normal text-muted-foreground">{formatInteger(count)}</span>
    </button>
  );
}

/** Every Phoenix perp, with whether Earn can hedge it. */
export function ScanTable({ rows, fetchedAt }: { rows: ScanRow[]; fetchedAt: number }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ScanKindFilter>("all");
  const [hedgeableOnly, setHedgeableOnly] = useState(false);
  const [sort, setSort] = useState<SortDirection>("desc");
  const ids = useId();

  const hedgeableCount = useMemo(() => rows.filter((r) => r.hedgeable).length, [rows]);
  const shown = useMemo(
    () => sortScanRows(filterScanRows(rows, { query, kind, hedgeableOnly }), sort),
    [rows, query, kind, hedgeableOnly, sort]
  );

  return (
    <>
      <section aria-label="Filters" className="flex flex-wrap items-center gap-2.5">
        <SearchField id={`${ids}-search`} value={query} onChange={setQuery} placeholder="Search SOL, NVDA" label="Search markets" className="w-[210px]" />
        <Segmented label="Market type" value={kind} options={KINDS} onChange={setKind} />
        <HedgeableToggle on={hedgeableOnly} count={hedgeableCount} onChange={setHedgeableOnly} />
        <Segmented label="Sort by funding APR" value={sort} options={SORTS} onChange={setSort} />
      </section>

      <section aria-labelledby={`${ids}-markets`} className="flex flex-col gap-2">
        <h2 id={`${ids}-markets`} className="sr-only">
          Phoenix markets
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-[13px] text-muted-foreground">
            {formatInteger(shown.length)} of {formatInteger(rows.length)} markets
          </p>
          <DataDelayed fetchedAt={fetchedAt} />
          <CoinGeckoCredit className="ml-auto">Open interest, volume, spot tokens, exit liquidity and medians via</CoinGeckoCredit>
        </div>
        {shown.length === 0 ? (
          <EmptyResults>
            {rows.length === 0
              ? "Phoenix lists no markets right now."
              : hedgeableOnly && hedgeableCount === 0
                ? "No Phoenix market can be hedged on Earn right now."
                : "No markets match these filters."}
          </EmptyResults>
        ) : (
          <div role="region" aria-label="Phoenix markets table, scrolls sideways" tabIndex={0} className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm">
            <table className="table-cards w-full min-w-[1120px] border-collapse text-[15px]">
              <caption className="sr-only">
                Every Phoenix perp, {sort === "desc" ? "highest" : "lowest"} funding APR first, with whether Earn can hedge it.
              </caption>
              <thead>
                <tr className="border-b text-sm">
                  <th scope="col" className={cn(TH, "px-4")}>
                    Market
                  </th>
                  <th scope="col" aria-sort={sort === "desc" ? "descending" : "ascending"} className={cn(TH, "text-right")}>
                    Funding APR
                    <span className="block text-xs font-normal text-muted-foreground">on Phoenix</span>
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Open interest
                    <Via />
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    24h volume
                    <Via />
                  </th>
                  <th scope="col" className={TH}>
                    Spot on Jupiter
                    <Via />
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Exit liquidity
                    <Via />
                  </th>
                  <th scope="col" className={TH}>
                    Market median
                    <Via />
                  </th>
                  <th scope="col" className={TH}>
                    Risk
                  </th>
                  <th scope="col" className={cn(TH, "px-4 text-right")}>
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.key} className="border-t">
                    <td className="row-full px-4 py-3.5">
                      <MarketCell row={r} />
                    </td>
                    <td data-label="Funding APR on Phoenix" className={cn(TD, "text-right")}>
                      <span className={cn("font-mono font-semibold", r.apr < 0 ? "text-destructive" : "text-positive")}>
                        {formatPercent(r.apr, { signed: true })}
                      </span>
                    </td>
                    <td data-label="Open interest · via CoinGecko" className={cn(TD, "text-right")}>
                      <span className="font-mono">{formatCompactUsd(r.openInterestUsd)}</span>
                    </td>
                    <td data-label="24h volume · via CoinGecko" className={cn(TD, "text-right")}>
                      <span className="font-mono">{formatCompactUsd(r.volume24hUsd)}</span>
                    </td>
                    <td data-label="Spot on Jupiter · via CoinGecko" className={TD}>
                      {r.spotAvailable ? <Badge variant="positive">Yes</Badge> : <Badge variant="secondary">No</Badge>}
                    </td>
                    <td data-label="Exit liquidity · via CoinGecko" className={cn(TD, "text-right")}>
                      {r.exitLiquidityUsd === null ? NO_FIGURE : <span className="font-mono">{formatCompactUsd(r.exitLiquidityUsd)}</span>}
                    </td>
                    <td data-label="Market median · via CoinGecko" className={TD}>
                      {r.median === null ? (
                        NO_FIGURE
                      ) : (
                        <>
                          <span className="block font-mono">{formatPercent(r.median.medianApr, { signed: true })}</span>
                          <span className="block text-xs text-muted-foreground">{formatInteger(r.median.venues)} venues</span>
                        </>
                      )}
                      {r.lasting && (
                        <span className="mt-0.5 block">
                          <LastingTag lasting={r.lasting} />
                        </span>
                      )}
                    </td>
                    <td data-label="Risk" className={TD}>
                      <GradeBadge state={r} />
                    </td>
                    <td className="row-full row-action px-4 py-3.5 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-2 max-sm:[&>*]:flex-1">
                        {r.hedgeable ? (
                          <Link
                            href={`/earn?coin=${encodeURIComponent(r.asset.symbol)}`}
                            className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg bg-primary px-3 font-medium whitespace-nowrap text-primary-foreground hover:bg-primary/90 max-sm:min-h-11"
                          >
                            Hedge on Earn<span className="sr-only">: {r.asset.symbol}</span>
                          </Link>
                        ) : (
                          <TradeLink href={r.marketUrl} srText={`${r.asset.symbol} on Phoenix`}>
                            Trade on Phoenix
                          </TradeLink>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
