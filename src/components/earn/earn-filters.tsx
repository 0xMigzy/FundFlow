"use client";

import { useId } from "react";
import { cn } from "cn";

import { FIELD, SearchField, WatchlistToggle } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
import { SIZE_PRESETS } from "@/lib/earn-view";
import { formatCompactUsd, formatInteger } from "@/lib/math";
import type { MarketType } from "@/lib/scanner-model";

const MARKET_TYPES = [
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
  { value: "all", label: "All" },
] as const;

export type EarnFilterState = {
  query: string;
  marketType: MarketType;
  watchOnly: boolean;
  sizeText: string;
};

/** Search, market type, watchlist and the size per leg with quick amounts. */
export function EarnFilters({
  value,
  onChange,
  watchCount,
  sizeError,
  showMarketType,
}: {
  value: EarnFilterState;
  onChange: (next: Partial<EarnFilterState>) => void;
  watchCount: number;
  /** Plain message when the size can't be used; null when it's valid. */
  sizeError: string | null;
  /** Efficient hedges are crypto only: the market type control hides for them. */
  showMarketType: boolean;
}) {
  const ids = useId();
  const sizeId = `${ids}-size`;
  const errorId = `${ids}-size-error`;
  return (
    <section aria-label="Market filters" className="flex flex-wrap items-end gap-x-3 gap-y-2.5">
      <SearchField
        id={`${ids}-search`}
        label="Search markets"
        value={value.query}
        onChange={(query) => onChange({ query })}
        placeholder="Search markets"
        className="w-[220px]"
      />
      {showMarketType && (
        <Segmented label="Market type" value={value.marketType} options={MARKET_TYPES} onChange={(marketType) => onChange({ marketType })} />
      )}
      <WatchlistToggle on={value.watchOnly} count={watchCount} onChange={(watchOnly) => onChange({ watchOnly })} />
      <div className="flex flex-col gap-1 md:ml-auto max-sm:basis-full">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={sizeId} className="text-sm text-muted-foreground">
            Size per leg ($)
          </label>
          <div className="relative">
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-muted-foreground">
              $
            </span>
            <input
              id={sizeId}
              inputMode="decimal"
              autoComplete="off"
              value={value.sizeText}
              onChange={(e) => onChange({ sizeText: e.target.value })}
              aria-invalid={sizeError !== null}
              aria-describedby={sizeError ? errorId : undefined}
              className={cn(
                FIELD,
                "h-9 w-[120px] pr-2.5 pl-6 text-right font-mono tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive max-sm:h-11"
              )}
            />
          </div>
          <div role="group" aria-label="Quick sizes" className="flex flex-wrap gap-1">
            {SIZE_PRESETS.map((p) => {
              const on = value.sizeText.replace(/,/g, "") === String(p);
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange({ sizeText: formatInteger(p) })}
                  className={cn(
                    "min-h-9 rounded-md border px-2 font-mono text-xs tabular-nums focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11 max-sm:min-w-11",
                    on ? "border-primary bg-accent text-accent-foreground" : "border-input bg-card text-muted-foreground hover:bg-muted"
                  )}
                >
                  {formatCompactUsd(p)}
                </button>
              );
            })}
          </div>
        </div>
        {sizeError && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {sizeError}
          </p>
        )}
      </div>
    </section>
  );
}
