"use client";

import { useId, useMemo, useState } from "react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import { HedgeDialog } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { hedgeCheckList } from "@/components/scanner/check-list";
import { CheckPills } from "@/components/scanner/check-pills";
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
import { hedgeChecks } from "@/lib/hedge-checks";
import { HEDGE_KIND_LABEL } from "@/lib/hedge-row";
import { bpsOfUsd, formatInteger, formatPercent, formatUsd, hedgeReturn } from "@/lib/math";
import { filterRows, type MarketType, type SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS, SPOT_PERP_SIZE_USD } from "@/lib/venues";

const MARKET_TYPES = [
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
  { value: "all", label: "All" },
] as const;

type Mode = "standard" | "efficient";
const MODES = [
  { value: "standard", label: HEDGE_KIND_LABEL.standard },
  { value: "efficient", label: HEDGE_KIND_LABEL.efficient },
] as const;

const MAX_AMOUNT_USD = 10_000_000;
const NET_APR_LABEL = `Net APR (${formatInteger(HOLD_DAYS)}d)`;

/**
 * The small line under return on capital: Net APR, and on staked rows what it
 * is made of (funding after fees + staking), so staking is visibly counted once.
 */
function NetAprLine({ row }: { row: SpotRow }) {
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
    <span className="block text-xs text-muted-foreground">
      {NET_APR_LABEL} <span className="font-mono">{formatPercent(parts?.netApr ?? row.netApr, { signed: true })}</span>
      {parts && (
        <span className="block whitespace-nowrap">
          funding <span className="font-mono">{formatPercent(parts.funding)}</span> + staking{" "}
          <span className="font-mono">{formatPercent(parts.staking)}</span>
        </span>
      )}
    </span>
  );
}

/** "1,000" → 1000; null unless a positive amount up to $10M. */
function parseAmount(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

/** "A, B or C". */
function orList(items: readonly string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** The one line under the switch, built from the markets Phoenix takes margin tokens on right now. */
function modeNote(mode: Mode, efficientRows: readonly SpotRow[]): string {
  if (mode === "standard") return "USDC is the margin for the short. Works on every market; a hedge ties up twice its size.";
  const margins = new Map<string, string[]>();
  for (const r of efficientRows) {
    if (!r.marginOption) continue;
    const list = margins.get(r.marginOption.perpSymbol) ?? [];
    if (!list.includes(r.margin)) list.push(r.margin);
    margins.set(r.marginOption.perpSymbol, list);
  }
  const base = "The coin you buy is the margin for the short instead of USDC, so a hedge ties up less capital.";
  if (margins.size === 0) return base;
  const several = [...margins].filter(([, list]) => list.length > 1).map(([perp, list]) => `on ${perp} the margin can be ${orList(list)}`);
  return `${base} Markets: ${[...margins.keys()].join(", ")}${several.length ? `; ${several.join("; ")}` : ""}.`;
}

/** Spot + perp: Phoenix shorts hedged with a Jupiter spot buy, with USDC or a margin token as margin. */
export function SpotScanner({ rows, efficientRows, fetchedAt }: { rows: SpotRow[]; efficientRows: SpotRow[]; fetchedAt: number }) {
  const [mode, setMode] = useState<Mode>("standard");
  const [query, setQuery] = useState("");
  const [marketType, setMarketType] = useState<MarketType>("crypto");
  const [watchOnly, setWatchOnly] = useState(false);
  const [amountText, setAmountText] = useState(formatInteger(SPOT_PERP_SIZE_USD));
  const watchlist = useWatchlist();
  const ids = useId();
  const activation = usePhoenixActivation();
  // One dialog for the table; `session` gives each opening a fresh quote.
  const [hedge, setHedge] = useState<{ row: SpotRow; amountUsd: number; session: number; open: boolean } | null>(null);

  const amount = parseAmount(amountText);
  const amountUsd = amount ?? SPOT_PERP_SIZE_USD;
  const all = mode === "standard" ? rows : efficientRows;
  // Rows arrive best first; filtering keeps that order.
  const shown = useMemo(
    () => filterRows(all, { query, marketType, watchlist: watchOnly ? watchlist.keys : null }),
    [all, query, marketType, watchOnly, watchlist.keys]
  );
  const note = useMemo(() => modeNote(mode, efficientRows), [mode, efficientRows]);

  return (
    <>
      <ScannerHeading id="spot-title" copy={SPOT_COPY} />

      <section aria-label="Hedge type" className="flex flex-col gap-1.5">
        <Segmented label="Hedge type" value={mode} options={MODES} onChange={setMode} />
        <p className="text-[13px] text-pretty text-muted-foreground">{note}</p>
      </section>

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
            {formatInteger(shown.length)} of {formatInteger(all.length)} hedges shown
          </p>
          <DataDelayed fetchedAt={fetchedAt} />
        </div>
        {shown.length === 0 ? (
          <EmptyResults>
            {all.length === 0
              ? mode === "standard"
                ? "No Phoenix market pays shorts with a spot token that passed the Jupiter checks right now."
                : "No Phoenix market that takes a margin token pays shorts right now."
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
            <table className="table-cards w-full min-w-[1040px] border-collapse text-[15px]">
              <caption className="sr-only">
                {HEDGE_KIND_LABEL[mode]}s: Phoenix shorts hedged with a Jupiter spot buy, best first. Figures per {formatUsd(amountUsd)} where they depend on size.
              </caption>
              <thead>
                <tr className="border-b text-sm">
                  <th scope="col" className={cn(TH, "px-4")}>
                    Coin and margin
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Funding APR
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Staking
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
                {shown.map((r) => {
                  // The CoinGecko checks for the size entered; without inputs, the $1,000 ones the row came with.
                  const checks = r.checkInputs
                    ? hedgeChecks({ ...r.checkInputs, apr: r.apr, hourlyRate: r.hourlyRate, amountUsd, tokenised: r.asset.kind === "rwa" })
                    : r.checks;
                  const lines = hedgeCheckList(checks, { margin: r.marginOption, tokenised: r.asset.kind === "rwa", amountUsd });
                  const canHedge = ONE_CLICK_READY && (r.marginOption === null || r.marginOption.buildable);
                  return (
                    <tr key={r.key} className="border-t">
                      <td className="row-full px-4 py-3.5">
                        <CoinCell
                          image={r.asset.image}
                          symbol={r.asset.symbol}
                          margin={r.margin}
                          flags={r.flags}
                          starred={watchlist.keys.includes(r.asset.key)}
                          onStar={() => watchlist.toggle(r.asset.key)}
                        />
                      </td>
                      <td data-label="Funding APR" className={cn(TD, "text-right")}>
                        <span className="font-mono">{formatPercent(r.apr, { signed: true })}</span>
                        {checks.lasting && (
                          <div className="mt-0.5 text-right max-sm:text-left">
                            <LastingTag lasting={checks.lasting} />
                          </div>
                        )}
                      </td>
                      <td data-label="Staking" className={cn(TD, "text-right")}>
                        {r.stakingYield === null ? (
                          <span aria-label="None">—</span>
                        ) : (
                          <>
                            <span className="font-mono text-positive">{formatPercent(r.stakingYield, { signed: true })}</span>
                            <span className="block text-xs whitespace-nowrap text-muted-foreground">via CoinGecko</span>
                          </>
                        )}
                      </td>
                      <td data-label="Return on capital" className={cn(TD, "text-right")}>
                        {r.returnOnCapital === null ? (
                          <span aria-label="No figure">—</span>
                        ) : (
                          <span className={cn("font-mono font-semibold", r.returnOnCapital < 0 ? "text-destructive" : "text-positive")}>
                            {formatPercent(r.returnOnCapital, { signed: true })}
                          </span>
                        )}
                        <NetAprLine row={r} />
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
                          {r.marginOption && !r.marginOption.buildable && (
                            <span className="text-[13px] text-muted-foreground max-sm:text-center">Opens after mainnet test</span>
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
          margin={hedge.row.margin}
          open={hedge.open}
          onOpenChange={(open) => setHedge((h) => (h ? { ...h, open } : h))}
        />
      )}
    </>
  );
}
