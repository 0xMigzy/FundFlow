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
import { HEDGES_COPY } from "@/components/scanner/copy";
import { LastingTag } from "@/components/scanner/lasting-tag";
import {
  CoinCell,
  DataDelayed,
  EmptyResults,
  FIELD,
  MarginSelect,
  SearchField,
  TD,
  TH,
  TradeLink,
  WatchlistToggle,
} from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import { Segmented } from "@/components/scanner/segmented";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { hedgeChecks } from "@/lib/hedge-checks";
import { bpsOfUsd, formatInteger, formatPercent, formatUsd, hedgeReturn } from "@/lib/math";
import { filterRows, hedgeMarkets, marginChoiceLabel, type MarketType, type SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS, SPOT_PERP_SIZE_USD } from "@/lib/venues";

const MARKET_TYPES = [
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
  { value: "all", label: "All" },
] as const;

const NET_APR_LABEL = `Net APR (${formatInteger(HOLD_DAYS)}d)`;

/**
 * The details line under return on capital: funding APR, Net APR (with its
 * funding and staking parts on staked rows, so staking counts once), staking,
 * and the recommended minimum size.
 */
function DetailsLine({ row, lasting }: { row: SpotRow; lasting: React.ReactNode }) {
  const parts =
    row.stakingYield === null
      ? null
      : hedgeReturn({
          amountUsd: SPOT_PERP_SIZE_USD,
          hourlyRate: row.hourlyRate,
          stakingYield: row.stakingYield,
          feesUsd: bpsOfUsd(SPOT_PERP_SIZE_USD, row.feesBps),
          capitalUsd: (row.capitalPer1000Usd * SPOT_PERP_SIZE_USD) / 1_000,
          holdDays: HOLD_DAYS,
        });
  return (
    <span className="mt-0.5 block text-xs text-muted-foreground">
      <span className="block whitespace-nowrap">
        Funding APR <span className="font-mono">{formatPercent(row.apr, { signed: true })}</span>
      </span>
      {lasting}
      <span className="block whitespace-nowrap">
        {NET_APR_LABEL} <span className="font-mono">{formatPercent(parts?.netApr ?? row.netApr, { signed: true })}</span>
        {parts && (
          <>
            {" "}
            = funding <span className="font-mono">{formatPercent(parts.funding)}</span> + staking <span className="font-mono">{formatPercent(parts.staking)}</span>
          </>
        )}
      </span>
      {row.stakingYield !== null && (
        <span className="block whitespace-nowrap">
          Staking <span className="font-mono text-positive">{formatPercent(row.stakingYield, { signed: true })}</span> via CoinGecko
        </span>
      )}
      <span className="block">
        {row.recommendedMinimumUsd === null ? (
          row.solUsd === null ? null : "No size keeps fees under a quarter of 30 days' earnings"
        ) : (
          <>
            Recommended minimum: <span className="font-mono">{formatUsd(Math.ceil(row.recommendedMinimumUsd))}</span>
          </>
        )}
      </span>
    </span>
  );
}

/** Hedges: hold the coin (or a margin token) and short it on Phoenix; one row per market with its margin choice. */
export function SpotScanner({ rows, efficientRows, fetchedAt }: { rows: SpotRow[]; efficientRows: SpotRow[]; fetchedAt: number }) {
  const [query, setQuery] = useState("");
  const [marketType, setMarketType] = useState<MarketType>("crypto");
  const [watchOnly, setWatchOnly] = useState(false);
  const [amountText, setAmountText] = useState(formatInteger(SPOT_PERP_SIZE_USD));
  // The margin picked per market; unset means the recommended one.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const watchlist = useWatchlist();
  const ids = useId();
  const activation = usePhoenixActivation();
  // One dialog for the table; `session` gives each opening a fresh quote.
  const [hedge, setHedge] = useState<{ row: SpotRow; amountUsd: number; session: number; open: boolean } | null>(null);

  const amount = parseAmountUsd(amountText);
  const amountUsd = amount ?? SPOT_PERP_SIZE_USD;
  // Markets arrive best first (by the recommended margin); filtering keeps that order.
  const markets = useMemo(() => hedgeMarkets(rows, efficientRows), [rows, efficientRows]);
  const shown = useMemo(() => {
    const keep = new Set(
      filterRows(
        markets.map((m) => ({ key: m.key, asset: m.recommended.row.asset })),
        { query, marketType, watchlist: watchOnly ? watchlist.keys : null }
      ).map((m) => m.key)
    );
    return markets.filter((m) => keep.has(m.key));
  }, [markets, query, marketType, watchOnly, watchlist.keys]);

  return (
    <>
      <ScannerHeading id="hedges-title" copy={HEDGES_COPY} />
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
            {formatInteger(shown.length)} of {formatInteger(markets.length)} hedges shown
          </p>
          <DataDelayed fetchedAt={fetchedAt} />
          <CoinGeckoCredit className="ml-auto">Checks and prices via</CoinGeckoCredit>
        </div>
        {shown.length === 0 ? (
          <EmptyResults>
            {markets.length === 0
              ? "No Phoenix market pays shorts right now with a coin or margin token that passed the Jupiter checks."
              : watchOnly && watchlist.keys.length === 0
                ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
                : "No hedges match these filters."}
          </EmptyResults>
        ) : (
          <div role="region" aria-label="Hedges" tabIndex={0} className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm">
            <table className="table-cards w-full min-w-[1040px] border-collapse text-[15px]">
              <caption className="sr-only">
                Hedges: Phoenix shorts against the coin or a margin token, best return on capital first. Figures per {formatUsd(amountUsd)} where they depend on size.
              </caption>
              <thead>
                <tr className="border-b text-sm">
                  <th scope="col" className={cn(TH, "px-4")}>
                    Coin and margin
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Return on capital
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Capital per $1,000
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
                {shown.map((m) => {
                  const choice = m.choices.find((c) => c.margin === picked[m.key]) ?? m.recommended;
                  const r = choice.row;
                  // The CoinGecko checks for the size entered; without inputs, the $1,000 ones the row came with.
                  const checks = r.checkInputs
                    ? hedgeChecks({ ...r.checkInputs, apr: r.apr, hourlyRate: r.hourlyRate, amountUsd, tokenised: r.asset.kind === "rwa" })
                    : r.checks;
                  const lines = hedgeCheckList(checks, { margin: r.marginOption, tokenised: r.asset.kind === "rwa", amountUsd });
                  const canHedge = ONE_CLICK_READY && choice.buildable;
                  return (
                    <tr key={m.key} className="border-t">
                      <td className="row-full px-4 py-3.5">
                        <CoinCell
                          image={r.asset.image}
                          symbol={r.asset.symbol}
                          flags={r.flags}
                          starred={watchlist.keys.includes(r.asset.key)}
                          onStar={() => watchlist.toggle(r.asset.key)}
                        />
                        <MarginSelect
                          id={`${ids}-${m.key}-margin`}
                          value={choice.margin}
                          options={m.choices.map((c) => ({ value: c.margin, label: marginChoiceLabel(c, c === m.recommended) }))}
                          onChange={(margin) => setPicked((p) => ({ ...p, [m.key]: margin }))}
                          className="mt-2 max-w-[300px] max-sm:max-w-none"
                        />
                      </td>
                      <td data-label="Return on capital" className={cn(TD, "text-right max-sm:text-left")}>
                        {r.returnOnCapital === null ? (
                          <span aria-label="No figure">—</span>
                        ) : (
                          <span className={cn("font-mono text-lg font-semibold", r.returnOnCapital < 0 ? "text-destructive" : "text-positive")}>
                            {formatPercent(r.returnOnCapital, { signed: true })}
                          </span>
                        )}
                        <DetailsLine
                          row={r}
                          lasting={
                            checks.lasting && (
                              <span className="my-0.5 block">
                                <LastingTag lasting={checks.lasting} />
                              </span>
                            )
                          }
                        />
                      </td>
                      <td data-label="Capital per $1,000" className={cn(TD, "text-right font-mono")}>
                        {formatUsd(r.capitalPer1000Usd)}
                      </td>
                      <td data-label="Checks" className={TD}>
                        <CheckPills lines={lines} className="max-w-[260px] max-sm:max-w-none" />
                      </td>
                      <td data-label="Risk" className={TD}>
                        <GradeBadge state={r} />
                      </td>
                      <td className="row-full row-action px-4 py-3.5 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-2 max-sm:[&>*]:flex-1">
                          {canHedge && (
                            <HedgeButton
                              symbol={r.asset.symbol}
                              activation={activation}
                              disabled={amount === null}
                              onHedge={() => setHedge((h) => ({ row: r, amountUsd, session: (h?.session ?? 0) + 1, open: true }))}
                            />
                          )}
                          {!choice.buildable && <span className="text-[13px] text-muted-foreground max-sm:text-center">Opens after mainnet test</span>}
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
          margin={hedge.row.margin}
          open={hedge.open}
          onOpenChange={(open) => setHedge((h) => (h ? { ...h, open } : h))}
        />
      )}
    </>
  );
}
