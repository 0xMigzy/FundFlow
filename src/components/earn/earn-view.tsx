"use client";

import { startTransition, useMemo, useState, ViewTransition } from "react";
import { cn } from "cn";

import { EarnColumns, EarnHeader } from "@/components/earn/earn-header";
import { FundingHistoryCard } from "@/components/earn/funding-history";
import { CARD, MarketLiquidity, MarketRisk, MarketSummary } from "@/components/earn/market-card";
import { MarketPicker } from "@/components/earn/market-picker";
import { ReviewDialog } from "@/components/earn/review-dialog";
import { Ticket } from "@/components/earn/ticket";
import { useEarnData } from "@/components/earn/use-earn-data";
import { HedgeDialog, parseAmountUsd } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { NavLink } from "@/components/nav-link";
import { PageView } from "@/components/page-view";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/components/use-polled-data";
import { useSessionState } from "@/components/use-session-state";
import { carryRows, DEFAULT_CARRY_FILTERS, DEFAULT_SIZE_USD, EXAMPLE_HOLD_DAYS, featuredRow, freshnessBySource, type EarnData } from "@/lib/earn-view";
import { formatInteger } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE, LEVERAGE_OPTIONS } from "@/lib/venues";

const DEFAULT_SIZE_TEXT = formatInteger(DEFAULT_SIZE_USD);
const parseSizeText = (v: unknown) => (typeof v === "string" ? v : null);
const parseLeverage = (v: unknown) => (LEVERAGE_OPTIONS.some((l) => l === v) ? (v as number) : null);
/** Every market, in Scan's recommended order: lower risk first, then the better net return on capital. */
const ALL_MARKETS = { ...DEFAULT_CARRY_FILTERS, minApr: -Infinity, hedgeableOnly: false };
const RECOMMENDED = { key: "recommended", dir: "desc" } as const;

/** The row `coin` names (its token or market symbol, any case), else null. */
function rowFor(rows: readonly SpotRow[], coin: string): SpotRow | null {
  const c = coin.toUpperCase();
  return rows.find((r) => r.asset.symbol.toUpperCase() === c || r.symbol.toUpperCase() === c) ?? null;
}

type Session = { session: number; open: boolean };
const next = (s: Session | null): Session => ({ session: (s?.session ?? 0) + 1, open: true });

/**
 * Earn: one Cash & carry hedge. The market (from `?coin=`, else the featured one) with its funding and risk on
 * the left, the ticket on the right; Review hedge runs live checks, then the signing dialog opens.
 */
export function EarnView({ initial, initialCoin, slippageBps }: { initial: EarnData | null; initialCoin: string; slippageBps: number }) {
  const earn = useEarnData(initial);
  const data = earn.data;
  const activation = usePhoenixActivation();
  const now = useNow(data?.fetchedAt ?? 0);

  const [coin, setCoin] = useState(initialCoin);
  const [amountText, setAmountText] = useSessionState("earn:size", DEFAULT_SIZE_TEXT, parseSizeText);
  const amountUsd = parseAmountUsd(amountText);
  const [leverage, setLeverage] = useSessionState("earn:leverage", DEFAULT_LEVERAGE, parseLeverage);
  const [review, setReview] = useState<Session | null>(null);
  const [signing, setSigning] = useState<Session | null>(null);

  const markets = useMemo(() => carryRows(data?.rows ?? [], ALL_MARKETS, [], RECOMMENDED), [data]);
  const row = !data ? null : coin ? rowFor(data.rows, coin) : featuredRow(data.rows);
  const unknownCoin = data !== null && coin !== "" && row === null;
  // Signing waits on Phoenix's funding and prices; every build fetches fresh quotes and simulates again.
  const stale = data !== null && freshnessBySource(data.freshness, now).market === "stale";

  const select = (r: SpotRow) => {
    // Keeps the market in the address bar for sharing without reloading the page.
    window.history.replaceState(null, "", `/earn?coin=${encodeURIComponent(r.asset.symbol)}`);
    startTransition(() => setCoin(r.asset.symbol));
  };
  const picker = <MarketPicker rows={markets} selected={row} leverage={leverage} onSelect={select} />;

  return (
    <PageView>
      <EarnHeader freshness={data?.freshness ?? null} settled={earn.settled} />

      {earn.error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <p>{earn.error}</p>
          <button
            type="button"
            onClick={earn.refresh}
            disabled={earn.refreshing}
            className="inline-flex min-h-11 items-center rounded-md border border-input px-4 font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Try again
          </button>
        </div>
      )}

      {!data ? (
        <div aria-hidden="true" className={cn(CARD, "flex h-[300px] flex-col gap-4 p-5")}>
          <Skeleton className="h-12 w-full max-w-sm" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : markets.length === 0 ? (
        <p className={cn(CARD, "p-5 text-muted-foreground")}>
          No Phoenix market has a verified Jupiter spot token right now. Markets show up here again once Phoenix and Jupiter report them.
        </p>
      ) : !row && !unknownCoin ? (
        <div className={cn(CARD, "flex flex-col items-start gap-3 p-5 max-sm:p-4")}>
          <p role="status" className="text-pretty">
            No market pays after fees right now. Pick one from Scan.
          </p>
          <NavLink href="/scan" className={cn(buttonVariants(), "h-11")}>
            Go to Scan
          </NavLink>
        </div>
      ) : unknownCoin || !row ? (
        <div className={cn(CARD, "flex flex-col gap-3 p-5 max-sm:p-4")}>
          <p role="status" className="text-pretty">
            <b className="font-semibold">“{coin}” isn&apos;t available for Cash &amp; carry.</b>{" "}
            <span className="text-muted-foreground">FundFlow lists Phoenix markets with a verified Jupiter spot token. Pick one of them:</span>
          </p>
          {picker}
        </div>
      ) : (
        <ViewTransition key={row.key} enter="ff-swap" exit="ff-swap" default="none">
          <EarnColumns
            summary={<MarketSummary row={row} picker={picker} amountUsd={amountUsd} leverage={leverage} />}
            ticket={
              <Ticket
                row={row}
                amountText={amountText}
                amountUsd={amountUsd}
                onAmount={setAmountText}
                leverage={leverage}
                onLeverage={setLeverage}
                activation={activation}
                slippageBps={slippageBps}
                onReview={() => setReview(next)}
              />
            }
            details={
              <>
                <FundingHistoryCard row={row} />
                <MarketLiquidity row={row} />
                <MarketRisk row={row} />
              </>
            }
          />
        </ViewTransition>
      )}

      {review && data && row && amountUsd !== null && (
        <ReviewDialog
          key={`review:${review.session}`}
          open={review.open}
          onOpenChange={(o) => setReview((s) => (s ? { ...s, open: o } : s))}
          row={row}
          page={data}
          amountUsd={amountUsd}
          leverage={leverage}
          slippageBps={slippageBps}
          onAgain={() => setReview(next)}
          onContinue={() => {
            setReview((s) => (s ? { ...s, open: false } : s));
            setSigning(next);
          }}
        />
      )}

      {signing && row && amountUsd !== null && (
        <HedgeDialog
          key={`signing:${signing.session}`}
          row={row}
          amountUsd={amountUsd}
          holdDays={EXAMPLE_HOLD_DAYS}
          leverage={leverage}
          onLeverage={setLeverage}
          stale={stale}
          open={signing.open}
          onOpenChange={(o) => setSigning((s) => (s ? { ...s, open: o } : s))}
          doneActions={
            <NavLink href="/portfolio" className={cn(buttonVariants(), "h-11")}>
              View position
            </NavLink>
          }
        />
      )}
    </PageView>
  );
}
