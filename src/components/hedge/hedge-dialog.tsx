"use client";

import { useEffect, useId, useState } from "react";
import { Check, Minus, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { Leg, Row, Sub, TransactionDialog } from "@/components/hedge/transaction-dialog";
import { CHECK_STATE_WORD, hedgeCheckList, type CheckState } from "@/components/scanner/check-list";
import { FIELD } from "@/components/scanner/parts";
import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { RiskLine } from "@/components/risk-line";
import { Badge } from "@/components/ui/badge";
import type { HedgeQuote } from "@/lib/hedge";
import type { Built } from "@/lib/hedge-flow";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS } from "@/lib/hedge-checks";
import {
  bpsOfUsd,
  formatBps,
  formatInteger,
  formatPercent,
  formatTokenAmount,
  formatUnits,
  formatUsd,
  formatUsdFine,
  hedgeReturn,
  standardCapitalUsd,
  sumTokenUnits,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS } from "@/lib/venues";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;

/** What the hedge costs and earns at this size, before any quote: from the row's figures. */
type Estimate = { feesUsd: number; capitalUsd: number; returnOnCapital: number | null };

function estimate(row: SpotRow, amountUsd: number): Estimate {
  const feesUsd = bpsOfUsd(amountUsd, row.feesBps);
  const capitalUsd = standardCapitalUsd(amountUsd);
  const { returnOnCapital } = hedgeReturn({ amountUsd, hourlyRate: row.hourlyRate, feesUsd, capitalUsd, holdDays: HOLD_DAYS });
  return { feesUsd, capitalUsd, returnOnCapital };
}

/** "1,000" → 1000; null unless a positive amount up to $10M. */
export function parseAmountUsd(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

const MAX_AMOUNT_USD = 10_000_000;
/** A new size re-quotes once typing pauses this long. */
const REQUOTE_AFTER_MS = 600;

/** One-click hedge: size with estimates → live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd: initialAmountUsd,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  /** The starting hedge size. */
  amountUsd: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [sizeText, setSizeText] = useState(formatInteger(initialAmountUsd));
  const typed = parseAmountUsd(sizeText);
  // The size the quote is for: the typed one once typing pauses.
  const [quotedUsd, setQuotedUsd] = useState(initialAmountUsd);
  useEffect(() => {
    if (typed === null || typed === quotedUsd) return;
    const timer = setTimeout(() => setQuotedUsd(typed), REQUOTE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [typed, quotedUsd]);
  const amountUsd = typed ?? quotedUsd;
  const est = estimate(row, amountUsd);
  const symbol = row.asset.symbol;

  return (
    <TransactionDialog<HedgeQuote>
      title={`Hedge · ${symbol}`}
      description="Buy on Jupiter and short on Phoenix together, with USDC as margin. If any step can't go through, none does."
      className="sm:max-w-lg"
      open={open}
      onOpenChange={onOpenChange}
      endpoint="/api/hedge"
      body={{ symbol: row.symbol, amountUsd: quotedUsd }}
      unavailable={typed === null ? "Enter a size up to $10,000,000." : null}
      header={(step) =>
        step === "done" ? null : (
          <Estimates
            row={row}
            amountUsd={amountUsd}
            est={est}
            sizeText={sizeText}
            sizeValid={typed !== null}
            onSize={setSizeText}
            locked={step === "checking" || step === "signing" || step === "confirming"}
          />
        )
      }
      preview={(build) => <Preview row={row} build={build} />}
      done={`Done: you bought ${symbol} on Jupiter and shorted it on Phoenix. It's in your Portfolio.`}
    />
  );
}

/** Everything known before the quote: size, four figures, why it's safe and the steps. */
function Estimates({
  row,
  amountUsd,
  est,
  sizeText,
  sizeValid,
  onSize,
  locked,
}: {
  row: SpotRow;
  amountUsd: number;
  est: Estimate;
  sizeText: string;
  sizeValid: boolean;
  onSize: (text: string) => void;
  /** The wallet is open or the transaction is on its way: the size can't change now. */
  locked: boolean;
}) {
  const ids = useId();
  const tokenised = row.asset.kind === "rwa";
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised,
  });
  const lines = hedgeCheckList(checks, { tokenised });
  const usd = formatUsd(amountUsd);
  const steps = [
    `Swap ${usd} USDC for ${row.asset.symbol} on Jupiter`,
    `Deposit ${usd} USDC on Phoenix as margin`,
    `Short ${usd} of ${row.asset.symbol} on Phoenix`,
  ];

  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={locked} className="flex flex-col gap-2 disabled:opacity-60">
        <legend className="sr-only">Size</legend>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          <label htmlFor={`${ids}-size`}>Size</label>
          <div className="relative">
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-foreground">
              $
            </span>
            <input
              id={`${ids}-size`}
              inputMode="decimal"
              value={sizeText}
              onChange={(e) => onSize(e.target.value)}
              aria-invalid={!sizeValid}
              aria-describedby={sizeValid ? undefined : `${ids}-size-error`}
              className={cn(
                FIELD,
                "h-9 w-[130px] pr-2.5 pl-6 font-mono text-[15px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive max-sm:h-11"
              )}
            />
          </div>
          {!sizeValid && (
            <span id={`${ids}-size-error`} className="text-destructive">
              Enter an amount up to $10,000,000
            </span>
          )}
        </div>
      </fieldset>

      <dl className="grid grid-cols-2 gap-2">
        <Tile label="Return on capital" sub={`A year, after fees, ${formatInteger(HOLD_DAYS)}-day hold`}>
          {est.returnOnCapital === null ? (
            "—"
          ) : (
            <span className={est.returnOnCapital < 0 ? "text-destructive" : "text-positive"}>{formatPercent(est.returnOnCapital, { signed: true })}</span>
          )}
        </Tile>
        <Tile label="Capital needed" sub={`The spot + ${usd} USDC margin`}>
          {formatUsd(est.capitalUsd)}
        </Tile>
        <Tile label="Funding APR (Phoenix)" sub={`Short ${row.asset.symbol}, right now`}>
          {formatPercent(row.apr, { signed: true })}
        </Tile>
        <Tile label="Fees" sub={`To get in and out · ${formatBps(row.feesBps)}`}>
          ≈ {formatUsdFine(est.feesUsd)}
        </Tile>
      </dl>

      <section aria-labelledby={`${ids}-safe`} className="rounded-lg border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${ids}-safe`} className="text-sm font-semibold">
            Why this is safe
          </h3>
          <GradeBadge state={row} />
        </div>
        <ul className="flex flex-col gap-2">
          {lines.map((l) => (
            <li key={l.key} className="flex items-start gap-2">
              <Badge variant={STATE_VARIANT[l.state]} className="mt-0.5 min-w-[68px]">
                <StateIcon state={l.state} />
                {CHECK_STATE_WORD[l.state]}
              </Badge>
              <span>
                <span className="font-medium">{l.label}</span>
                <Sub>{l.detail}</Sub>
              </span>
            </li>
          ))}
        </ul>
        <CoinGeckoCredit className="mt-2">Checks via</CoinGeckoCredit>
        <RiskLine className="mt-2 border-t pt-2" />
      </section>

      <section aria-labelledby={`${ids}-steps`} className="rounded-lg border p-3">
        <h3 id={`${ids}-steps`} className="mb-2 text-sm font-semibold">
          In one transaction
        </h3>
        <ol className="flex flex-col gap-1.5">
          {steps.map((s, i) => (
            <li key={s} className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-xs font-semibold"
              >
                {i + 1}
              </span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-[13px] text-muted-foreground">Every step fills in full, or the whole transaction reverts and nothing happens.</p>
      </section>
    </div>
  );
}

const STATE_VARIANT = { pass: "positive", warn: "warning", none: "secondary" } as const;

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "pass" ? Check : state === "warn" ? TriangleAlert : Minus;
  return <Icon aria-hidden="true" strokeWidth={2.5} />;
}

function Tile({ label, sub, children }: { label: string; sub: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border px-3 py-2.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-lg font-semibold">{children}</dd>
      <dd className="text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}

/** What the live quote fixes: exact amounts, the short's lots, the network fee, and warnings against the live mark. */
function Preview({ row, build }: { row: SpotRow; build: Built<HedgeQuote> }) {
  const { quote } = build;
  const { amountUsd } = quote;
  const symbol = row.asset.symbol;
  const tokens = sumTokenUnits([quote.spot.tokensOut], quote.spot.decimals);
  const minTokens = sumTokenUnits([quote.spot.minTokensOut], quote.spot.decimals);
  const shortUnits = Number(quote.short.baseUnits);
  const shortUsd = valueUsd(shortUnits, quote.short.markPriceUsd);
  // Phoenix trades in whole lots: what the rounded short leaves of the spot.
  const left = unhedgedUnits(tokens, shortUnits);
  // The CoinGecko checks for this amount, against the live Phoenix mark.
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    markUsd: quote.short.markPriceUsd,
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised: row.asset.kind === "rwa",
  });
  const warnings = failedChecks(checks).map((f) => f.reason);

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5 rounded-lg border p-3">
        <Leg term="Buy on Jupiter">
          ≈ {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {symbol} for {formatUsd(amountUsd)} USDC
          <Sub>
            At least {formatTokenAmount(minTokens, TOKEN_DECIMALS_SHOWN)} {symbol}, or nothing happens.
          </Sub>
        </Leg>
        <Leg term="Short on Phoenix">
          {quote.short.baseUnits} {symbol} ≈ {formatUsd(shortUsd)} at {formatUsd(quote.short.markPriceUsd)}
          <Sub>
            Rounded down to Phoenix&apos;s {quote.short.lotSize} {symbol} lots. Fills completely at {formatUsd(quote.short.priceLimitUsd)} or better, or
            nothing happens.
          </Sub>
        </Leg>
        <Leg term={left >= 0 ? "Left unhedged" : "Shorted beyond the spot"}>
          ≈ {formatTokenAmount(Math.abs(left), TOKEN_DECIMALS_SHOWN)} {symbol} ≈ {formatUsdFine(valueUsd(Math.abs(left), quote.short.markPriceUsd))}
          <Sub>The spot minus the rounded short; its price moves aren&apos;t hedged.</Sub>
        </Leg>
        <Leg term="Margin on Phoenix">{`${formatUsd(amountUsd)} USDC deposited for the short`}</Leg>
      </dl>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You spend">
          {formatUnits(BigInt(quote.usdcUnits), USDC_DECIMALS)} USDC + {formatUnits(BigInt(quote.networkFeeLamports), SOL_DECIMALS)} SOL network fee
        </Row>
      </dl>

      {warnings.length > 0 && (
        <div role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">Check before you sign.</b>
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {row.flags.includes("marketClosed") && (
        <p role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">US market closed.</b> {symbol}&apos;s price can jump when trading opens, and the token and the perp can drift apart until then.
        </p>
      )}

      <ul className="flex flex-col gap-1 text-[13px] text-muted-foreground">
        <li className="flex items-center gap-1.5">
          <Check aria-hidden="true" className="size-3.5 text-positive" strokeWidth={2.5} />
          Simulated before your wallet opens
        </li>
        <li className="flex items-center gap-1.5">
          <Check aria-hidden="true" className="size-3.5 text-positive" strokeWidth={2.5} />
          Sign once in your wallet
        </li>
      </ul>
    </div>
  );
}
