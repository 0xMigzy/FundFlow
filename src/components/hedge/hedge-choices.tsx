"use client";

import { useId } from "react";
import { cn } from "cn";

import { limitReason } from "@/components/hedge/hedge-plan";
import { formatLeverage, formatPercent, formatUsd, MAX_HEDGE_LEVERAGE } from "@/lib/math";
import { LEVERAGE_OPTIONS } from "@/lib/venues";

/** Segmented look (scanner/segmented.tsx): the chosen leverage outlined in the text colour on the page colour. */
const OPTION =
  "inline-flex min-h-[30px] items-center justify-center rounded-md border border-transparent px-3 py-1 text-sm font-medium text-muted-foreground aria-pressed:border-foreground aria-pressed:bg-background aria-pressed:text-foreground disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-3 focus-visible:ring-ring/50 outline-none max-sm:min-h-11 max-sm:min-w-11";

/** Neutral at 1×, amber at 2×, red at 3×. */
export function leverageTone(leverage: number): string | undefined {
  if (leverage >= MAX_HEDGE_LEVERAGE) return "text-destructive";
  if (leverage > 1) return "text-warning";
  return undefined;
}

/** 1×, 2×, 3×, those above Phoenix's limit at this size switched off; the liquidation price live. */
export function LeverageChoice({
  value,
  marketMax,
  onChange,
  liquidation,
}: {
  value: number;
  /** Phoenix's limit on this market at this size; null when unknown (Phoenix refuses past it when building). */
  marketMax: number | null;
  onChange: (leverage: number) => void;
  liquidation: { priceUsd: number; rise: number } | null;
}) {
  const ids = useId();
  const capped = marketMax !== null && LEVERAGE_OPTIONS.some((l) => l > marketMax);
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${ids}-label`} className="text-[13px] text-muted-foreground">
        Leverage
      </span>
      <div role="group" aria-labelledby={`${ids}-label`} className="flex w-fit flex-wrap gap-0.5 rounded-md bg-muted p-[3px]">
        {LEVERAGE_OPTIONS.map((l) => {
          const over = marketMax !== null && l > marketMax;
          return (
            <button
              key={l}
              type="button"
              aria-pressed={value === l}
              disabled={over}
              aria-describedby={over ? `${ids}-cap` : undefined}
              onClick={() => onChange(l)}
              className={OPTION}
            >
              {formatLeverage(l)}
            </button>
          );
        })}
      </div>
      {capped && (
        <p id={`${ids}-cap`} className="text-xs text-muted-foreground">
          {limitReason(marketMax)}
        </p>
      )}
      <p className={cn("text-[13px]", leverageTone(value))} aria-live="polite">
        {liquidation ? (
          <>
            {formatLeverage(value)} · liquidation at <span className="font-medium tabular-nums">{formatUsd(liquidation.priceUsd)}</span>, a{" "}
            <span className="tabular-nums">{formatPercent(liquidation.rise, { decimals: 0 })}</span> price rise away
          </>
        ) : (
          <span className="text-muted-foreground">Liquidation price shows with the quote.</span>
        )}
      </p>
    </div>
  );
}
