"use client";

import { useId } from "react";
import { Check, Minus, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { MarginChoice, LeverageChoice } from "@/components/hedge/hedge-choices";
import { USDC, type Plan } from "@/components/hedge/hedge-plan";
import { Sub } from "@/components/hedge/transaction-dialog";
import { CHECK_STATE_WORD, hedgeCheckList, type CheckState } from "@/components/scanner/check-list";
import { FIELD } from "@/components/scanner/parts";
import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { RiskLine } from "@/components/risk-line";
import { Badge } from "@/components/ui/badge";
import type { HedgeQuote } from "@/lib/hedge";
import { formatBps, formatInteger, formatLeverage, formatPercent, formatUsd, formatUsdFine } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** Everything known before the quote: size, hold, margin, leverage, four figures, why it's safe and the steps. */
export function Estimates({
  row,
  p,
  quote,
  sizeText,
  sizeValid,
  onSize,
  onMargin,
  requestedLeverage,
  onLeverage,
  aboveEfficientMax,
  onSwitchToStandard,
  locked,
}: {
  row: SpotRow;
  p: Plan;
  quote: HedgeQuote | null;
  sizeText: string;
  sizeValid: boolean;
  onSize: (text: string) => void;
  onMargin: (margin: string) => void;
  requestedLeverage: number;
  onLeverage: (leverage: number) => void;
  aboveEfficientMax: boolean;
  onSwitchToStandard: () => void;
  /** The wallet is open or the transaction is on its way: nothing can change now. */
  locked: boolean;
}) {
  const ids = useId();
  const { option } = p;
  const symbol = row.asset.symbol;
  const lines = hedgeCheckList(p.checks, { tokenised: !option && row.asset.kind === "rwa", margin: option?.token });
  const usd = formatUsd(p.amountUsd);
  const onPhoenix = formatUsd(p.usdcOnPhoenixUsd);
  const steps = option
    ? [
        `Swap ${usd} USDC for ${option.token} on Jupiter, straight into Phoenix as margin`,
        `Top up ${onPhoenix} USDC for Phoenix's haircut`,
        `Short ${usd} of ${symbol} on Phoenix`,
      ]
    : [`Swap ${usd} USDC for ${symbol} on Jupiter`, `Deposit ${onPhoenix} USDC on Phoenix as margin`, `Short ${usd} of ${symbol} on Phoenix`];
  // The quote's liquidation once quoted, else the estimate from the row's mark.
  const liquidation =
    quote && quote.liquidationPriceUsd !== null && quote.liquidationRise !== null
      ? { priceUsd: quote.liquidationPriceUsd, rise: quote.liquidationRise }
      : p.liquidation;

  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={locked} className="flex flex-col gap-3 disabled:opacity-60">
        <legend className="sr-only">Your hedge</legend>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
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
          </div>
          <p className="basis-full tabular-nums">
            {p.example ?? `${formatInteger(p.holdDays)}-day hold example`}
            <span className="sr-only">. An example at today&apos;s rate, not a promise; you can close any time.</span>
          </p>
          {!sizeValid && (
            <span id={`${ids}-size-error`} className="basis-full text-destructive">
              Enter an amount up to $10,000,000
            </span>
          )}
        </div>

        {row.marginOptions.length > 0 && <MarginChoice row={row} value={option?.token ?? USDC} onChange={onMargin} />}

        <LeverageChoice
          symbol={symbol}
          p={p}
          requested={requestedLeverage}
          onChange={onLeverage}
          liquidation={liquidation}
          aboveEfficientMax={aboveEfficientMax}
          onSwitchToStandard={onSwitchToStandard}
        />
      </fieldset>

      <dl className="grid grid-cols-2 gap-2">
        <Tile label="Return on capital" sub={`A year, after fees, ${formatInteger(p.holdDays)}-day example, ${formatLeverage(p.leverage)}`}>
          {p.returnOnCapital === null ? (
            "—"
          ) : (
            <span className={p.returnOnCapital < 0 ? "text-destructive" : "text-positive"}>{formatPercent(p.returnOnCapital, { signed: true })}</span>
          )}
        </Tile>
        <Tile label="Capital needed" sub={option ? `The spot + ${onPhoenix} USDC top-up` : `The spot + ${onPhoenix} USDC margin`}>
          {formatUsd(p.capitalUsd)}
        </Tile>
        <Tile label="Funding APR (Phoenix)" sub={`Short ${symbol}, right now`}>
          {formatPercent(row.apr, { signed: true })}
        </Tile>
        {option?.kind === "staked" && option.stakingYield !== null ? (
          <Tile label="Staking" sub={`${option.token}, 30-day, via CoinGecko`}>
            {formatPercent(option.stakingYield, { signed: true })}
          </Tile>
        ) : (
          <Tile label="Fees" sub={p.feesUsd === null ? "No Jupiter quote right now" : `To get in and out · ${formatBps(p.feesBps ?? 0)}`}>
            {p.feesUsd === null ? "—" : `≈ ${formatUsdFine(p.feesUsd)}`}
          </Tile>
        )}
      </dl>

      <section aria-labelledby={`${ids}-safe`} className="rounded-lg border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${ids}-safe`} className="text-sm font-semibold">
            Why this is safe
          </h3>
          <GradeBadge state={row} labels="risk" />
        </div>
        <ul className="flex flex-col gap-2">
          {lines.map((l) => (
            <li key={l.key} className="flex items-start gap-2">
              <Badge variant={STATE_VARIANT[l.state]} className="mt-0.5 min-w-[68px]">
                <StateIcon state={l.state} />
                {CHECK_STATE_WORD[l.state]}
              </Badge>
              <span>
                <span className="font-medium">{l.key === "exit" && option ? `${l.label} (${option.token})` : l.label}</span>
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
      <dd className="mt-0.5 font-mono text-lg font-semibold tabular-nums">{children}</dd>
      <dd className="text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}
