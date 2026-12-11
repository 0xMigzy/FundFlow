"use client";

import { useId } from "react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { LeverageChoice, leverageTone } from "@/components/hedge/hedge-choices";
import type { Plan } from "@/components/hedge/hedge-plan";
import { Sub } from "@/components/hedge/two-step-dialog";
import { RiskLine } from "@/components/risk-line";
import { CHECK_STATE_WORD, hedgeCheckList } from "@/components/scanner/check-list";
import { FIELD } from "@/components/scanner/parts";
import type { OpenSpotQuote } from "@/lib/hedge";
import { formatDecimalDays, formatInteger, formatLeverage, formatPercent, formatUsd, formatUsdFine } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** Everything known before the quote: size, leverage, the figures at that leverage, the market checks. */
export function Estimates({
  row,
  p,
  quote,
  sizeText,
  sizeValid,
  onSize,
  onLeverage,
  locked,
}: {
  row: SpotRow;
  p: Plan;
  quote: OpenSpotQuote | null;
  sizeText: string;
  sizeValid: boolean;
  onSize: (text: string) => void;
  onLeverage: (leverage: number) => void;
  /** The wallet is open, a transaction is on its way or step 1 landed: nothing can change now. */
  locked: boolean;
}) {
  const ids = useId();
  const lines = hedgeCheckList(p.checks, { tokenised: row.asset.kind === "rwa" });
  // The quote's liquidation once quoted at this leverage, else the estimate from the row's mark.
  const liquidation = quote && quote.leverage === p.leverage && quote.liquidation ? quote.liquidation : p.liquidation;

  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={locked} className="flex flex-col gap-3 disabled:opacity-60">
        <legend className="sr-only">Size and leverage</legend>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${ids}-size`}>Size</label>
            <div className="relative">
              <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-foreground">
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
                  "h-9 w-[130px] pr-2.5 pl-6 text-[15px] text-foreground tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive max-sm:h-11"
                )}
              />
            </div>
          </div>
          <p className="basis-full tabular-nums">
            {p.example}
            <span className="sr-only">. An example at today&apos;s rate, not a promise; you can close any time.</span>
          </p>
          {!sizeValid && (
            <span id={`${ids}-size-error`} className="basis-full text-destructive">
              Enter an amount up to $10,000,000
            </span>
          )}
        </div>

        <LeverageChoice value={p.leverage} marketMax={p.marketMax} onChange={onLeverage} liquidation={liquidation} />
      </fieldset>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-3">
        <Tile label="Return on capital" sub={`A year, after fees, ${formatInteger(p.holdDays)}-day example, ${formatLeverage(p.leverage)}`}>
          {p.returnOnCapital === null ? (
            "—"
          ) : (
            <span className={p.returnOnCapital < 0 ? "text-destructive" : "text-positive"}>{formatPercent(p.returnOnCapital, { signed: true })}</span>
          )}
        </Tile>
        <Tile label="Per $1,000 a day" sub={`Per $1,000 deposited, after fees, ${formatLeverage(p.leverage)}`}>
          {p.perThousandPerDayUsd === null ? "—" : formatUsdFine(p.perThousandPerDayUsd, { signed: true })}
        </Tile>
        <Tile label="Pays back in" sub={`Fees ${formatUsdFine(p.feesUsd)} to get in and out`}>
          {p.breakEvenDays === null ? "Not at today's rate" : formatDecimalDays(p.breakEvenDays)}
        </Tile>
        <Tile label="Capital needed" sub={`The spot + ${formatUsd(p.marginUsd)} USDC margin`}>
          <span className={leverageTone(p.leverage)}>{formatUsd(p.capitalUsd)}</span>
        </Tile>
      </dl>

      <section aria-labelledby={`${ids}-checks`} className="flex flex-col gap-2 border-t pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${ids}-checks`} className="text-sm font-semibold">
            Market checks
          </h3>
          <GradeBadge state={row} labels="risk" />
        </div>
        <ul className="flex flex-col gap-2">
          {lines.map((l) => (
            <li key={l.key}>
              <span className="font-medium">
                {l.label}: {CHECK_STATE_WORD[l.state]}
              </span>
              <Sub>{l.detail}</Sub>
            </li>
          ))}
        </ul>
        <RiskLine />
      </section>
    </div>
  );
}

function Tile({ label, sub, children }: { label: string; sub: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{children}</dd>
      <dd className="text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}
