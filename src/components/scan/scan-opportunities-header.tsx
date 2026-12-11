"use client";

import { ChevronDown } from "lucide-react";

import { SORT_OPTIONS, sortLabel } from "@/components/scan/figures";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatInteger } from "@/lib/math";
import type { ScanSortKey } from "@/lib/scan-routes";

const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

/** "Hedge opportunities", the market and route counts, and the sort. */
export function ScanOpportunitiesHeader({
  markets,
  routes,
  sort,
  onSort,
}: {
  markets: number;
  routes: number;
  sort: ScanSortKey;
  onSort: (key: ScanSortKey) => void;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div className="flex flex-col gap-0.5">
        <h2 id="opportunities-title" className="text-lg font-semibold">
          Hedge opportunities
        </h2>
        <p role="status" className="text-sm text-muted-foreground tabular-nums">
          {plural(markets, "market", "markets")} · {plural(routes, "eligible route", "eligible routes")}
        </p>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-input px-2.5 text-sm text-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11">
          <span className="text-muted-foreground">Sort:</span>
          {sortLabel(sort)}
          <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Sort by</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={sort} onValueChange={(v: ScanSortKey) => onSort(v)}>
              {SORT_OPTIONS.map((o) => (
                <DropdownMenuRadioItem key={o.key} value={o.key} className="min-h-9 max-sm:min-h-11">
                  {o.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
