"use client";

import { useId, useMemo, useState } from "react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { ReturnOnCapital } from "@/components/return-on-capital";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import { HedgeDialog } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { SPOT_COPY } from "@/components/scanner/copy";
import { LastingTag } from "@/components/scanner/lasting-tag";
import {
  CoinCell,
  DataDelayed,
  EmptyResults,
  FIELD,
  SearchField,
  TD,
  TH,
  TradeLink,
  WatchlistToggle,
} from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import { Segmented } from "@/components/scanner/segmented";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { dailyFundingUsd, formatDecimalDays, formatInteger, formatPercent, formatUsd } from "@/lib/math";
import type { HedgeMargin } from "@/lib/efficient-hedge-config";
import { filterRows, type MarketType, type SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS, SPOT_PERP_SIZE_USD } from "@/lib/venues";

const MARKET_TYPES = [
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
  { value: "all", label: "All" },
] as const;

const MAX_AMOUNT_USD = 10_000_000;
const NET_APR_LABEL = `Net APR (${formatInteger(HOLD_DAYS)}d)`;

/** "1,000" → 1000; null unless a positive amount up to $10M. */
function parseAmount(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

/** Spot + perp: Phoenix shorts hedged with a Jupiter spot buy, best net APR first. */
export function SpotScanner({ rows, fetchedAt }: { rows: SpotRow[]; fetchedAt: number }) {
  const [query, setQuery] = useState("");
  const [marketType, setMarketType] = useState<MarketType>("crypto");
  const [watchOnly, setWatchOnly] = useState(false);
  const [amountText, setAmountText] = useState(formatInteger(SPOT_PERP_SIZE_USD));
  const watchlist = useWatchlist();
  const ids = useId();
  const activation = usePhoenixActivation();
  // One dialog for the table; `session` gives each opening a fresh quote.
  const [hedge, setHedge] = useState<{ row: SpotRow; amountUsd: number; margin: HedgeMargin; session: number; open: boolean } | null>(null);

  const amount = parseAmount(amountText);
  const amountUsd = amount ?? SPOT_PERP_SIZE_USD;
  // Rows arrive best net APR first; filtering keeps that order.
  const shown = useMemo(
    () => filterRows(rows, { query, marketType, watchlist: watchOnly ? watchlist.keys : null }),
    [rows, query, marketType, watchOnly, watchlist.keys]
  );
  const earn = (r: SpotRow) => formatUsd(dailyFundingUsd(amountUsd, r.hourlyRate));

  return (
    <>
      <ScannerHeading id="spot-title" copy={SPOT_COPY} />

      <section aria-label="Filters" className="flex flex-wrap items-center gap-2.5">
        <SearchField
          id={`${ids}-search`}
          value={query}
          onChange={setQuery}
          placeholder="Search JUP, SOL, NVDA"
          className="w-[210px]"
        />
        <Segmented label="Market type" value={marketType} options={MARKET_TYPES} onChange={setMarketType} />
        <p className="inline-flex min-h-9 items-center rounded-lg bg-muted px-3 text-sm text-muted-foreground max-sm:min-h-11">
          Short on&nbsp;<b className="font-medium text-foreground">Phoenix</b>&nbsp;·&nbsp;Buy on&nbsp;
          <b className="font-medium text-foreground">Jupiter</b>
        </p>
        <WatchlistToggle on={watchOnly} count={watchlist.keys.length} onChange={setWatchOnly} />
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <label htmlFor={`${ids}-amount`}>Size per leg</label>
          <div className="relative">
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-foreground">
              $
            </span>
            <input
              id={`${ids}-amount`}
              inputMode="decimal"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              aria-invalid={amount === null}
              aria-describedby={amount === null ? `${ids}-amount-error` : undefined}
              className={cn(
                FIELD,
                "h-9 w-[110px] pr-2.5 pl-6 font-mono text-[15px] text-foreground outline-none aria-invalid:border-destructive max-sm:h-11"
              )}
            />
          </div>
          {amount === null && (
            <span id={`${ids}-amount-error`} className="text-destructive">
              Enter an amount up to $10,000,000
            </span>
          )}
        </div>
      </section>

      <section aria-label="Hedge results" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-[13px] text-muted-foreground">
            {formatInteger(shown.length)} of {formatInteger(rows.length)} hedges shown
          </p>
          <DataDelayed fetchedAt={fetchedAt} />
        </div>
        {shown.length === 0 ? (
          <EmptyResults>
            {rows.length === 0
              ? "No Phoenix market pays shorts with a spot token that passed the Jupiter checks right now."
              : watchOnly && watchlist.keys.length === 0
                ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
                : "No hedges match these filters."}
          </EmptyResults>
        ) : (
          <div
            role="region"
            aria-label="Spot + perp hedges"
            tabIndex={0}
            className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm"
          >
            <table className="table-cards w-full min-w-[900px] border-collapse text-[15px]">
              <caption className="sr-only">Spot + perp hedges on Phoenix and Jupiter, sorted by net APR, highest first.</caption>
              <thead>
                <tr className="border-b text-sm">
                  <th scope="col" className={cn(TH, "px-4")}>
                    Coin
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    You earn
                  </th>
                  <th scope="col" aria-sort="descending" className={cn(TH, "text-right")}>
                    {NET_APR_LABEL} <span aria-hidden="true">↓</span>
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Funding APR
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Fees paid back in
                  </th>
                  <th scope="col" className={TH}>
                    Risk
                  </th>
                  <th scope="col" className={cn(TH, "px-4 text-right")}>
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.key} className="border-t">
                    <td className="row-full px-4 py-3.5">
                      <CoinCell
                        image={r.asset.image}
                        symbol={r.asset.symbol}
                        flags={r.flags}
                        starred={watchlist.keys.includes(r.asset.key)}
                        onStar={() => watchlist.toggle(r.asset.key)}
                      />
                    </td>
                    <td data-label="You earn" className={cn(TD, "text-right")}>
                      <div className="font-mono font-semibold text-positive">≈ {earn(r)}</div>
                      <div className="text-xs text-muted-foreground">a day on {formatUsd(amountUsd)}</div>
                    </td>
                    <td data-label={NET_APR_LABEL} className={cn(TD, "text-right")}>
                      <span className={cn("font-mono font-semibold", r.netApr < 0 ? "text-destructive" : "text-positive")}>
                        {formatPercent(r.netApr, { signed: true })}
                      </span>
                      <ReturnOnCapital value={r.returnOnCapital} />
                    </td>
                    <td data-label="Funding APR" className={cn(TD, "text-right")}>
                      <span className="font-mono">{formatPercent(r.apr, { signed: true })}</span>
                      {r.checks.lasting && (
                        <div className="mt-0.5 text-right max-sm:text-left">
                          <LastingTag lasting={r.checks.lasting} />
                        </div>
                      )}
                    </td>
                    <td data-label="Fees paid back in" className={cn(TD, "text-right")}>
                      {r.breakEvenDays === null ? "Never" : formatDecimalDays(r.breakEvenDays)}
                    </td>
                    <td data-label="Risk" className={TD}>
                      <GradeBadge state={r} />
                    </td>
                    <td className="row-full row-action px-4 py-3.5 text-right">
                      <div className="flex flex-wrap justify-end gap-2 max-sm:[&>*]:flex-1">
                        {ONE_CLICK_READY && (
                          <HedgeButton
                            symbol={r.asset.symbol}
                            activation={activation}
                            disabled={amount === null}
                            {...(r.efficient ? { label: "Standard hedge", detail: "USDC margin" } : {})}
                            onHedge={() =>
                              setHedge((h) => ({ row: r, amountUsd, margin: "usdc", session: (h?.session ?? 0) + 1, open: true }))
                            }
                          />
                        )}
                        {ONE_CLICK_READY && r.efficient && (
                          <HedgeButton
                            symbol={r.asset.symbol}
                            activation={activation}
                            disabled={amount === null}
                            label="Efficient hedge"
                            detail={`margin: ${r.efficient.margin}`}
                            onHedge={() =>
                              setHedge((h) => ({ row: r, amountUsd, margin: r.efficient!.margin, session: (h?.session ?? 0) + 1, open: true }))
                            }
                          />
                        )}
                        <TradeLink href={r.marketUrl} srText={`short ${r.asset.symbol} on Phoenix`}>
                          Trade
                        </TradeLink>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {hedge && (
        <HedgeDialog
          key={hedge.session}
          row={hedge.row}
          amountUsd={hedge.amountUsd}
          margin={hedge.margin}
          open={hedge.open}
          onOpenChange={(open) => setHedge((h) => (h ? { ...h, open } : h))}
        />
      )}
    </>
  );
}
