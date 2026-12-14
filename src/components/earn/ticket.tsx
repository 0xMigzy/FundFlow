"use client";

import { useId } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { TrendingDown, TrendingUp } from "lucide-react";
import { cn } from "cn";

import { costAt, ticketFees } from "@/components/earn/figures";
import { InfoTip } from "@/components/earn/opportunity-parts";
import { parseCollateral, parseQuote, useDebounced, useJson } from "@/components/earn/use-json";
import { ONE_CLICK_READY, ReviewHedgeButton } from "@/components/hedge/earn-button";
import { LeverageChoice } from "@/components/hedge/hedge-choices";
import { plan } from "@/components/hedge/hedge-plan";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import { TradeLink } from "@/components/scanner/parts";
import { useWalletBalances } from "@/components/wallet/use-wallet-balances";
import { EXAMPLE_HOLD_DAYS, rowEstimates } from "@/lib/earn-view";
import { ATOMIC_NOTE, NETWORK_FEE_NOTE } from "@/lib/hedge-flow";
import {
  formatDecimalDays,
  formatInteger,
  formatPercent,
  formatTokenUsd,
  formatUsd,
  formatUsdFine,
  sumTokenUnits,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** A new size re-quotes the swap once typing pauses this long. */
const REQUOTE_AFTER_MS = 600;
/** /api/quote's ceiling on a quote. */
const MAX_QUOTE_USD = 1_000_000;
export const QUICK_SIZES = [500, 1_000, 5_000, 10_000] as const;
const DASH = "—";

/** A figure that briefly highlights when its value changes (never counts up). */
function Flash({ children, className }: { children: string; className?: string }) {
  return (
    <span key={children} className={cn("tabular-nums duration-200 animate-in fade-in-50", className)}>
      {children}
    </span>
  );
}

/**
 * The hedge ticket: size per leg, leverage, both legs from a live Jupiter quote, capital, fees,
 * the 7-day example and slippage, then Review hedge. Wallet only needed for the wallet figures and the review.
 */
export function Ticket({
  row,
  amountText,
  amountUsd,
  onAmount,
  leverage,
  onLeverage,
  activation,
  slippageBps,
  onReview,
}: {
  row: SpotRow;
  amountText: string;
  /** The parsed size per leg; null while the text isn't a valid amount. */
  amountUsd: number | null;
  onAmount: (text: string) => void;
  leverage: number;
  onLeverage: (leverage: number) => void;
  activation: Activation;
  /** The build's slippage tolerance (hedge-tx.ts HEDGE_SLIPPAGE_BPS, passed from the server page). */
  slippageBps: number;
  onReview: () => void;
}) {
  const ids = useId();
  const symbol = row.asset.symbol;
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const balances = useWalletBalances(publicKey);
  const collateral = useJson(wallet ? `/api/phoenix/collateral?wallet=${wallet}` : null, parseCollateral);
  const quotedUsd = useDebounced(amountUsd, REQUOTE_AFTER_MS);
  const quotable = quotedUsd !== null && quotedUsd <= MAX_QUOTE_USD;
  const quote = useJson(quotable ? `/api/quote?symbol=${encodeURIComponent(row.symbol)}&amountUsd=${quotedUsd}` : null, parseQuote);
  // A quote counts only for the size on screen.
  const q = quote.status === "ready" && quotedUsd === amountUsd ? quote.data : null;

  const size = amountUsd ?? 0;
  const p = plan(row, { amountUsd: size, holdDays: EXAMPLE_HOLD_DAYS, leverage });
  const idleMarginUsd = collateral.status === "ready" ? collateral.data.idleMarginUsd : null;
  const fees = ticketFees(row, size, leverage, q?.priceImpactPct ?? null, idleMarginUsd);
  const example = rowEstimates(row, size, EXAMPLE_HOLD_DAYS, leverage);
  const breakEven = costAt(row, size).breakEvenDays;
  const tokens = q && amountUsd !== null ? formatTokenUsd(sumTokenUnits([q.tokensOut], q.decimals), symbol, amountUsd) : null;
  const quoting = amountUsd !== null && q === null && (quote.status === "loading" || quotedUsd !== amountUsd);
  const quoteMissing =
    amountUsd === null
      ? "Enter a valid size"
      : amountUsd > MAX_QUOTE_USD
        ? `Jupiter quotes up to ${formatUsd(MAX_QUOTE_USD)}`
        : quoting
          ? "Quoting on Jupiter…"
          : "Jupiter isn't quoting right now";
  const v = (text: string) => (amountUsd === null ? DASH : text);

  return (
    <section aria-labelledby={`${ids}-title`} className="flex flex-col gap-5 rounded-lg border bg-card p-5 shadow-sm max-sm:p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 id={`${ids}-title`} className="text-lg font-semibold">
          Hedge ticket
        </h2>
        <span className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-sm font-medium">
          <RemoteLogo src={row.asset.image} size={16} />
          {symbol}
        </span>
      </div>

      <p className="-mt-2 text-[13px] text-muted-foreground">USDC margin</p>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-amount`} className="text-[13px] text-muted-foreground">
          Size per leg
        </label>
        <div className="relative">
          <input
            id={`${ids}-amount`}
            inputMode="decimal"
            autoComplete="off"
            value={amountText}
            onChange={(e) => onAmount(e.target.value)}
            aria-invalid={amountUsd === null}
            aria-describedby={amountUsd === null ? `${ids}-amount-error` : undefined}
            className="h-12 w-full rounded-md border border-input bg-card pr-16 pl-3 text-xl tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
          />
          <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
            USDC
          </span>
        </div>
        {amountUsd === null && (
          <p id={`${ids}-amount-error`} className="text-[13px] text-destructive">
            Enter an amount above $0, up to $10,000,000
          </p>
        )}
        <div role="group" aria-label="Quick sizes" className="grid grid-cols-4 gap-1.5">
          {QUICK_SIZES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={amountUsd === s}
              onClick={() => onAmount(formatInteger(s))}
              className="inline-flex min-h-9 items-center justify-center rounded-md border px-2 text-sm font-medium tabular-nums outline-none transition-colors duration-200 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground max-sm:min-h-11"
            >
              {formatUsd(s)}
            </button>
          ))}
        </div>
      </div>

      <LeverageChoice value={leverage} marketMax={p.marketMax} onChange={onLeverage} liquidation={p.liquidation} />

      <div className="flex flex-col gap-2" aria-busy={quoting}>
        <h3 className="text-[13px] text-muted-foreground">The two legs</h3>
        <dl className="flex flex-col gap-2 rounded-md border p-3 text-sm">
          <div className="flex items-start gap-2">
            <TrendingUp aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <dt className="sr-only">Leg 1</dt>
            <dd className="font-medium">
              Buy <Flash>{tokens ? `≈ ${tokens}` : `${DASH} ${symbol}`}</Flash> on Jupiter
              {!tokens && <span className="block text-xs font-normal text-muted-foreground">{quoteMissing}</span>}
            </dd>
          </div>
          <div className="flex items-start gap-2">
            <TrendingDown aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <dt className="sr-only">Leg 2</dt>
            <dd className="font-medium">
              Short <Flash>{tokens ? `≈ ${tokens}` : `${DASH} ${symbol}`}</Flash> on Phoenix, in whole lots
            </dd>
          </div>
          <p className="text-xs text-muted-foreground text-pretty">
            The buy is the same dollar size as the short.{" "}
            {ATOMIC_NOTE}
          </p>
        </dl>
      </div>

      <dl className="flex flex-col divide-y rounded-md border text-[13px]">
        <Line label="Required capital" tip="Everything the hedge ties up: the spot buy plus the short's USDC margin (size ÷ leverage).">
          <Flash className="font-semibold">{v(formatUsd(fees.capitalUsd))}</Flash>
          <Sub>{v(`${formatUsd(size)} spot + ${formatUsd(fees.marginUsd)} margin`)}</Sub>
        </Line>
        {wallet && (
          <>
            <Line label="Wallet USDC needed" tip="The spot plus whatever margin free Phoenix collateral doesn't already cover.">
              <Flash>{v(formatUsd(fees.walletNeededUsd))}</Flash>
            </Line>
            <Line label="Wallet USDC available">
              {balances.status === "ready" ? formatUsd(balances.usdc) : balances.status === "error" ? "Couldn't read" : "Reading…"}
            </Line>
            <Line label="Free Phoenix collateral">
              {collateral.status === "ready" ? (idleMarginUsd === null ? "Not reported" : formatUsd(idleMarginUsd)) : collateral.status === "error" ? "Couldn't read" : "Reading…"}
            </Line>
          </>
        )}
      </dl>

      <section aria-labelledby={`${ids}-fees`} className="flex flex-col gap-2">
        <h3 id={`${ids}-fees`} className="text-[13px] text-muted-foreground">
          Estimated fees
        </h3>
        <dl className="flex flex-col divide-y rounded-md border text-[13px]">
          <Line label="Phoenix taker, in and out" tip="Phoenix's taker fee to open and later close the short, plus its spread.">
            <Flash>{v(formatUsdFine(fees.perpFeesUsd))}</Flash>
          </Line>
          <Line label="Jupiter round trip" tip="The cost to buy the spot on Jupiter now and sell it later. FundFlow estimates it from a $1,000 round-trip quote it takes every hour.">
            <Flash>{v(formatUsdFine(fees.spotFeesUsd))}</Flash>
          </Line>
          <Line label="Total trading fees">
            <Flash className="font-semibold">{v(formatUsdFine(fees.feesUsd))}</Flash>
          </Line>
          <Line label="Live price impact" tip="How far this buy moves Jupiter's price, from a live quote at this size. Part of the round trip above.">
            {q?.priceImpactPct == null || amountUsd === null ? (
              DASH
            ) : (
              <Flash>{formatPercent(q.priceImpactPct, { signed: true, decimals: 2 })}</Flash>
            )}
          </Line>
          <Line label="Slippage tolerance" tip="How far the swap and short prices may move against you. If they move further, the transaction fails.">
            {formatPercent(slippageBps / 10_000, { decimals: 2 })}
          </Line>
          <p className="px-3 py-2 text-xs text-muted-foreground text-pretty">
            Plus Solana&apos;s network fee in SOL, shown before you sign. {NETWORK_FEE_NOTE}
          </p>
        </dl>
      </section>

      <section aria-labelledby={`${ids}-example`} className="flex flex-col gap-2">
        <h3 id={`${ids}-example`} className="text-[13px] text-muted-foreground">
          Example: held {formatInteger(EXAMPLE_HOLD_DAYS)} days at the 7-day average funding
        </h3>
        <dl className="flex flex-col divide-y rounded-md border text-[13px]">
          <Line label="Funding income">
            <Flash className={example.fundingUsd < 0 ? "text-destructive" : undefined}>{v(formatUsdFine(example.fundingUsd, { signed: true }))}</Flash>
          </Line>
          <Line label="Trading fees">
            <Flash>{v(formatUsdFine(-example.feesUsd, { signed: true }))}</Flash>
          </Line>
          <Line label="Est. net profit">
            <Flash className={cn("font-semibold", example.netUsd < 0 ? "text-destructive" : "text-positive")}>
              {v(formatUsdFine(example.netUsd, { signed: true }))}
            </Flash>
          </Line>
          <Line label="Est. net ROC (annualised)" tip="The example's net profit on the required capital, as a yearly rate.">
            <Flash className={cn("font-semibold", example.returnOnCapital !== null && example.returnOnCapital < 0 ? "text-destructive" : "text-positive")}>
              {amountUsd === null || example.returnOnCapital === null ? DASH : formatPercent(example.returnOnCapital)}
            </Flash>
          </Line>
          <Line label="Break-even">
            <Flash>{amountUsd === null ? DASH : breakEven === null ? "Not at this funding" : formatDecimalDays(breakEven)}</Flash>
          </Line>
          <p className="px-3 py-2 text-xs text-muted-foreground">No lock-up: close any time.</p>
        </dl>
      </section>

      {/* Stays in view at the bottom of the window while the ticket scrolls with the page (above the phone nav). */}
      <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex flex-col gap-2 rounded-b-lg border-t bg-card px-5 pt-3 pb-5 max-sm:bottom-[calc(64px+env(safe-area-inset-bottom))] max-sm:-mx-4 max-sm:-mb-4 max-sm:px-4 max-sm:pb-4">
        {ONE_CLICK_READY ? (
          <ReviewHedgeButton symbol={symbol} activation={activation} onReview={onReview} disabled={amountUsd === null} />
        ) : (
          <TradeLink href={row.marketUrl} srText={`short ${symbol} on Phoenix`}>
            Trade on Phoenix
          </TradeLink>
        )}
        <p className="text-center text-xs text-muted-foreground">Review runs live checks before you sign</p>
      </div>
    </section>
  );
}

function Line({ label, tip, children }: { label: string; tip?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-3 py-1.5">
      <dt className="inline-flex items-center gap-1.5">
        {label}
        {tip && <InfoTip label={`About ${label.toLowerCase()}`}>{tip}</InfoTip>}
      </dt>
      <dd className="flex flex-col items-end text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function Sub({ children }: { children: React.ReactNode }) {
  return <span className="text-xs font-normal text-muted-foreground">{children}</span>;
}
