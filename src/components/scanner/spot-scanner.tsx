"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { cn } from "cn";

import { EfficientSection, type PayingRow } from "@/components/earn/efficient-section";
import { clampLeverage, returnAt, standardMax, standardOrder } from "@/components/earn/figures";
import { StandardSection, standardRowId } from "@/components/earn/standard-section";
import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { HedgeDialog, parseAmountUsd } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { RiskLine } from "@/components/risk-line";
import { EARN_COPY } from "@/components/scanner/copy";
import { DataDelayed, FIELD, SearchField, WatchlistToggle } from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import { Segmented } from "@/components/scanner/segmented";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { formatInteger } from "@/lib/math";
import { filterRows, type MarketType, type SpotRow } from "@/lib/scanner-model";
import { DEFAULT_HOLD_DAYS, HOLD_OPTIONS, SPOT_PERP_SIZE_USD } from "@/lib/venues";

const MARKET_TYPES = [
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
  { value: "all", label: "All" },
] as const;

const HOLDS = HOLD_OPTIONS.map((d) => ({ value: String(d), label: `${formatInteger(d)} days` }));

type Hedge = { row: SpotRow; margin: string; leverage: number; review: boolean; session: number; open: boolean };

/** Earn: the Efficient hedge cards, then the Standard hedge table, at the chosen size and hold. */
export function SpotScanner({
  rows,
  efficientRows,
  fetchedAt,
  initialQuery = "",
}: {
  rows: SpotRow[];
  efficientRows: SpotRow[];
  fetchedAt: number;
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [marketType, setMarketType] = useState<MarketType>("crypto");
  const [watchOnly, setWatchOnly] = useState(false);
  const [amountText, setAmountText] = useState(formatInteger(SPOT_PERP_SIZE_USD));
  const [holdDays, setHoldDays] = useState<number>(DEFAULT_HOLD_DAYS);
  const [leverages, setLeverages] = useState<Record<string, number>>({});
  const [highlight, setHighlight] = useState<string | null>(null);
  const watchlist = useWatchlist();
  const ids = useId();
  const activation = usePhoenixActivation();
  // One dialog for the page; `session` gives each opening a fresh quote.
  const [hedge, setHedge] = useState<Hedge | null>(null);

  const amount = parseAmountUsd(amountText);
  const amountUsd = amount ?? SPOT_PERP_SIZE_USD;

  // Efficient: ranked at 1× over the chosen hold; the search narrows them too.
  const { paying, notPaying } = useMemo(() => {
    const paying: PayingRow[] = [];
    const notPaying: SpotRow[] = [];
    for (const row of filterRows(efficientRows, { query, marketType: "all", watchlist: null })) {
      const roc = returnAt(row, holdDays);
      if (roc !== null && roc > 0) paying.push({ row, returnOnCapital: roc });
      else notPaying.push(row);
    }
    paying.sort((a, b) => b.returnOnCapital - a.returnOnCapital);
    return { paying, notPaying };
  }, [efficientRows, query, holdDays]);

  const shown = useMemo(
    () => standardOrder(filterRows(rows, { query, marketType, watchlist: watchOnly ? watchlist.keys : null }), holdDays),
    [rows, query, marketType, watchOnly, watchlist.keys, holdDays]
  );

  // After "Switch to Standard", bring the row into view once it renders.
  useEffect(() => {
    if (!highlight) return;
    const el = document.getElementById(standardRowId(highlight)) ?? document.getElementById("standard");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
    el?.focus({ preventScroll: true });
  }, [highlight]);

  const open = (row: SpotRow, margin: string, leverage: number, review: boolean) =>
    setHedge((h) => ({ row, margin, leverage, review, session: (h?.session ?? 0) + 1, open: true }));

  /** The Standard row for an Efficient row's market, at `leverage` (or as near as Phoenix allows); opens its dialog when asked. */
  const switchToStandard = (efficient: SpotRow, leverage: number, { openDialog }: { openDialog: boolean }) => {
    const standard = rows.find((r) => r.symbol === efficient.symbol);
    setQuery("");
    setMarketType("all");
    setWatchOnly(false);
    if (!standard) {
      setHedge((h) => (h ? { ...h, open: false } : h));
      document.getElementById("standard")?.scrollIntoView({ block: "start" });
      return;
    }
    const lev = clampLeverage(leverage, standardMax(standard, amountUsd));
    setLeverages((l) => ({ ...l, [standard.key]: lev }));
    setHighlight(standard.key);
    if (openDialog) open(standard, "USDC", lev, false);
  };

  return (
    <>
      <ScannerHeading id="earn-title" copy={EARN_COPY} />
      <section aria-label="Filters" className="flex flex-wrap items-center gap-2.5">
        <SearchField id={`${ids}-search`} value={query} onChange={setQuery} placeholder="Search JUP, SOL, NVDA" className="w-[210px]" />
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
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <span aria-hidden="true">Hold for</span>
          <Segmented label="Hold for" value={String(holdDays)} options={HOLDS} onChange={(v) => setHoldDays(Number(v))} />
        </div>
        <DataDelayed fetchedAt={fetchedAt} />
        <CoinGeckoCredit className="ml-auto">Checks and prices via</CoinGeckoCredit>
      </section>

      <EfficientSection
        paying={paying}
        notPaying={notPaying}
        holdDays={holdDays}
        amountUsd={amountUsd}
        amountValid={amount !== null}
        activation={activation}
        onHedge={(row, leverage) => open(row, row.margin, leverage, false)}
        onSwitchToStandard={(row, leverage) => switchToStandard(row, leverage, { openDialog: false })}
      />

      <StandardSection
        rows={rows}
        shown={shown}
        empty={
          rows.length === 0
            ? "Nothing pays after fees right now. When a Phoenix market's funding covers the cost of a hedge, it shows up here."
            : watchOnly && watchlist.keys.length === 0
              ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
              : "No hedges match these filters."
        }
        holdDays={holdDays}
        amountUsd={amountUsd}
        amountValid={amount !== null}
        leverages={leverages}
        onLeverage={(key, l) => setLeverages((prev) => ({ ...prev, [key]: l }))}
        highlight={highlight}
        activation={activation}
        onHedge={(row, leverage, review) => open(row, "USDC", leverage, review)}
        watched={watchlist.keys}
        onStar={watchlist.toggle}
        filters={
          <div className="flex flex-wrap items-center gap-2.5">
            <Segmented label="Market type" value={marketType} options={MARKET_TYPES} onChange={setMarketType} />
            <WatchlistToggle on={watchOnly} count={watchlist.keys.length} onChange={setWatchOnly} />
          </div>
        }
      />

      <div className="flex flex-col gap-2">
        <RiskLine />
        <CoinGeckoCredit>Checks, prices and staking via</CoinGeckoCredit>
      </div>

      {hedge && (
        <HedgeDialog
          key={hedge.session}
          row={hedge.row}
          amountUsd={amountUsd}
          holdDays={holdDays}
          leverage={hedge.leverage}
          margin={hedge.margin}
          review={hedge.review}
          open={hedge.open}
          onOpenChange={(o) => setHedge((h) => (h ? { ...h, open: o } : h))}
          onSwitchToStandard={(leverage) => switchToStandard(hedge.row, leverage, { openDialog: true })}
        />
      )}
    </>
  );
}
