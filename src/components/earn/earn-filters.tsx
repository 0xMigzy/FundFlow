"use client";

import { useId } from "react";

import { SearchField, WatchlistToggle } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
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
};

/** Search, market type and watchlist, for both tables. */
export function EarnFilters({
  value,
  onChange,
  watchCount,
}: {
  value: EarnFilterState;
  onChange: (next: Partial<EarnFilterState>) => void;
  watchCount: number;
}) {
  const id = useId();
  return (
    <section aria-label="Market filters" className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
      <SearchField
        id={`${id}-search`}
        label="Search markets"
        value={value.query}
        onChange={(query) => onChange({ query })}
        placeholder="Search markets"
        className="w-[220px]"
      />
      <Segmented label="Market type" value={value.marketType} options={MARKET_TYPES} onChange={(marketType) => onChange({ marketType })} />
      <WatchlistToggle on={value.watchOnly} count={watchCount} onChange={(watchOnly) => onChange({ watchOnly })} />
    </section>
  );
}
