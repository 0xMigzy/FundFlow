"use client";

import { useId, useMemo, useState } from "react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { HedgeDialog, parseAmountUsd } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { hedgeCheckList } from "@/components/scanner/check-list";
import { CheckPills } from "@/components/scanner/check-pills";
import { EARN_COPY } from "@/components/scanner/copy";
import { LastingTag } from "@/components/scanner/lasting-tag";
import { CoinCell, DataDelayed, EmptyResults, FIELD, SearchField, TD, TH, TradeLink, WatchlistToggle } from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import { Segmented } from "@/components/scanner/segmented";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { hedgeChecks } from "@/lib/hedge-checks";
import { formatDays, formatInteger, formatPercent, formatUsd, standardCapitalUsd } from "@/lib/math";
import { filterRows, type MarketType, type SpotRow } from "@/lib/scanner-model";
import { SPOT_PERP_SIZE_USD } from "@/lib/venues";

const MARKET_TYPES = [
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
  { value: "all", label: "All" },
] as const;

/** Hedges: buy the coin on Jupiter and short it on Phoenix, with USDC as margin. */
export function SpotScanner({ rows, fetchedAt, initialQuery = "" }: { rows: SpotRow[]; fetchedAt: number; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [marketType, setMarketType] = useState<MarketType>("crypto");
  const [watchOnly, setWatchOnly] = useState(false);
  const [amountText, setAmountText] = useState(formatInteger(SPOT_PERP_SIZE_USD));
  const watchlist = useWatchlist();
  const ids = useId();
  const activation = usePhoenixActivation();
  // One dialog for the table; `session` gives each opening a fresh quote.
  const [hedge, setHedge] = useState<{ row: SpotRow; amountUsd: number; session: number; open: boolean } | null>(null);

  const amount = parseAmountUsd(amountText);
  const amountUsd = amount ?? SPOT_PERP_SIZE_USD;
  const capitalUsd = standardCapitalUsd(amountUsd);
  // Rows arrive best first; filtering keeps that order.
  const shown = useMemo(
    () => filterRows(rows, { query, marketType, watchlist: watchOnly ? watchlist.keys : null }),
    [rows, query, marketType, watchOnly, watchlist.keys]
  );

  return (
    <>
      <ScannerHeading id="earn-title" copy={EARN_COPY} />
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
          <CoinGeckoCredit className="ml-auto">Checks and prices via</CoinGeckoCredit>
        </div>
        {shown.length === 0 ? (
          <EmptyResults>
            {rows.length === 0
              ? "Nothing pays after fees right now. When a Phoenix market's funding covers the cost of a hedge, it shows up here."
              : watchOnly && watchlist.keys.length === 0
                ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
                : "No hedges match these filters."}
          </EmptyResults>
        ) : (
          <div role="region" aria-label="Hedges" tabIndex={0} className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm">
            <table className="table-cards w-full min-w-[1040px] border-collapse text-[15px]">
              <caption className="sr-only">
                Hedges: buy on Jupiter, short on Phoenix, best return on capital first. Capital is the spot plus the same in USDC margin:{" "}
                {formatUsd(capitalUsd)} for {formatUsd(amountUsd)} per leg.
              </caption>
              <thead>
                <tr className="border-b text-sm">
                  <th scope="col" className={cn(TH, "px-4")}>
                    Coin
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Return on capital
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Funding APR
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Fees paid back in
                  </th>
                  <th scope="col" className={TH}>
                    Checks
                  </th>
                  <th scope="col" className={TH}>
                    Risk
                  </th>
                  <th scope="col" className={cn(TH, "px-4 text-right")}>
                    Hedge
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  // The CoinGecko checks for the size entered; without inputs, the $1,000 ones the row came with.
                  const checks = r.checkInputs
                    ? hedgeChecks({ ...r.checkInputs, apr: r.apr, hourlyRate: r.hourlyRate, amountUsd, tokenised: r.asset.kind === "rwa" })
                    : r.checks;
                  const lines = hedgeCheckList(checks, { tokenised: r.asset.kind === "rwa" });
                  return (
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
                      <td data-label="Return on capital" className={cn(TD, "text-right max-sm:text-left")}>
                        <span className="font-mono text-lg font-semibold text-positive">{formatPercent(r.returnOnCapital, { signed: true })}</span>
                        <span className="mt-0.5 block text-xs whitespace-nowrap text-muted-foreground">
                          A year on <span className="font-mono">{formatUsd(capitalUsd)}</span>, after fees
                        </span>
                      </td>
                      <td data-label="Funding APR" className={cn(TD, "text-right max-sm:text-left")}>
                        <span className="font-mono">{formatPercent(r.apr, { signed: true })}</span>
                        {checks.lasting && (
                          <span className="mt-0.5 block">
                            <LastingTag lasting={checks.lasting} />
                          </span>
                        )}
                      </td>
                      <td data-label="Fees paid back in" className={cn(TD, "text-right max-sm:text-left")}>
                        {r.breakEvenDays === null ? <span aria-label="No figure">—</span> : formatDays(r.breakEvenDays)}
                      </td>
                      <td data-label="Checks" className={TD}>
                        <CheckPills lines={lines} className="max-w-[260px] max-sm:max-w-none" />
                      </td>
                      <td data-label="Risk" className={TD}>
                        <GradeBadge state={r} />
                      </td>
                      <td className="row-full row-action px-4 py-3.5 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-2 max-sm:[&>*]:flex-1">
                          {ONE_CLICK_READY && (
                            <HedgeButton
                              symbol={r.asset.symbol}
                              activation={activation}
                              disabled={amount === null}
                              onHedge={() => setHedge((h) => ({ row: r, amountUsd, session: (h?.session ?? 0) + 1, open: true }))}
                            />
                          )}
                          <TradeLink href={r.marketUrl} srText={`short ${r.asset.symbol} on Phoenix`}>
                            Trade
                          </TradeLink>
                        </div>
                      </td>
                    </tr>
                  );
                })}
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
          open={hedge.open}
          onOpenChange={(open) => setHedge((h) => (h ? { ...h, open } : h))}
        />
      )}
    </>
  );
}
