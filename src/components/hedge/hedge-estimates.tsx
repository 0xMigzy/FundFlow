"use client";

import { useId } from "react";

import { GradeBadge } from "@/components/grade-badge";
import { leverageTone } from "@/components/hedge/hedge-choices";
import type { Plan } from "@/components/hedge/hedge-plan";
import { Sub } from "@/components/hedge/two-step-dialog";
import { RiskLine } from "@/components/risk-line";
import { CHECK_STATE_WORD, hedgeCheckList } from "@/components/scanner/check-list";
import type { OpenSpotQuote } from "@/lib/hedge";
import { formatLeverage, formatPercent, formatUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** The dialog's first view: the hedge chosen in the Earn ticket in one line, and the market checks at that size. */
export function Estimates({ row, p, quote }: { row: SpotRow; p: Plan; quote: OpenSpotQuote | null }) {
  const ids = useId();
  const lines = hedgeCheckList(p.checks, { tokenised: row.asset.kind === "rwa" });
  // The quote's liquidation once quoted at this leverage, else the estimate from the row's mark.
  const liquidation = quote && quote.leverage === p.leverage && quote.liquidation ? quote.liquidation : p.liquidation;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-muted-foreground tabular-nums">
        <span className="font-medium text-foreground">{formatUsd(p.amountUsd)}</span> each side ·{" "}
        <span className={leverageTone(p.leverage)}>{formatLeverage(p.leverage)}</span> · capital {formatUsd(p.capitalUsd)}
        {liquidation && (
          <>
            {" "}
            · liquidation at {formatUsd(liquidation.priceUsd)}, a {formatPercent(liquidation.rise, { decimals: 0 })} rise away
          </>
        )}
      </p>
      <p className="text-[13px] text-muted-foreground tabular-nums">{p.example}</p>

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
