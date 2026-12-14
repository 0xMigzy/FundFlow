"use client";

import { useId, useRef, useState } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { cn } from "cn";

import { RemoteLogo } from "@/components/remote-logo";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fundingAprOf, netRocOf } from "@/lib/earn-view";
import { formatPercent } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/**
 * The market selector: a searchable list of every Cash & carry market with its funding APR and
 * estimated net ROC at the ticket's leverage. Type to filter, arrows to move, Enter to pick, Escape to close.
 */
export function MarketPicker({
  rows,
  selected,
  leverage,
  onSelect,
}: {
  /** In the order to list them. */
  rows: readonly SpotRow[];
  selected: SpotRow | null;
  leverage: number;
  onSelect: (row: SpotRow) => void;
}) {
  const ids = useId();
  const listId = `${ids}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const q = query.trim().toLowerCase();
  const shown = q ? rows.filter((r) => r.asset.symbol.toLowerCase().includes(q) || r.asset.name.toLowerCase().includes(q)) : rows;
  const activeIndex = Math.min(active, shown.length - 1);

  const pick = (row: SpotRow) => {
    onSelect(row);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (shown.length === 0) return;
      const next = (activeIndex + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
      setActive(next);
      document.getElementById(`${ids}-opt-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : shown.length - 1);
    } else if (e.key === "Enter" && shown[activeIndex]) {
      e.preventDefault();
      pick(shown[activeIndex]);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery("");
          setActive(Math.max(0, rows.findIndex((r) => r.key === selected?.key)));
        }
      }}
    >
      <PopoverTrigger
        aria-haspopup="listbox"
        aria-label={selected ? `Market: ${selected.asset.symbol}, ${selected.asset.name}. Change market` : "Choose a market"}
        className="flex min-h-12 w-full items-center gap-3 rounded-md border border-input bg-background px-3 py-2 text-left outline-none transition-colors duration-200 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 sm:w-auto sm:min-w-[320px]"
      >
        {selected ? (
          <>
            <RemoteLogo src={selected.asset.image} size={32} className="size-8" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-xl leading-tight font-semibold">{selected.asset.symbol}</span>
              <span className="truncate text-[13px] text-muted-foreground">{selected.asset.name}</span>
            </span>
          </>
        ) : (
          <span className="flex-1 font-medium">Choose a market</span>
        )}
        <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" initialFocus={inputRef} className="w-[min(440px,calc(100vw-2rem))] gap-0 p-0">
        <div className="flex items-center gap-2 border-b px-3">
          <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={shown[activeIndex] ? `${ids}-opt-${activeIndex}` : undefined}
            aria-label="Search markets"
            placeholder="Search by symbol or name"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div className="flex justify-between gap-3 px-3 pt-2 pb-1 text-xs text-muted-foreground" aria-hidden="true">
          <span>Market</span>
          <span>Funding APR · Est. net ROC</span>
        </div>
        <ul id={listId} role="listbox" aria-label="Markets" className="max-h-[min(360px,60dvh)] overflow-y-auto p-1">
          {shown.length === 0 && <li className="px-3 py-4 text-sm text-muted-foreground">No market matches “{query.trim()}”.</li>}
          {shown.map((r, i) => {
            const apr = fundingAprOf(r);
            const roc = netRocOf(r, leverage);
            const isSelected = r.key === selected?.key;
            return (
              <li
                key={r.key}
                id={`${ids}-opt-${i}`}
                role="option"
                aria-selected={isSelected}
                onClick={() => pick(r)}
                onMouseMove={() => setActive(i)}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm",
                  i === activeIndex && "bg-muted"
                )}
              >
                <RemoteLogo src={r.asset.image} size={24} className="size-6" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{r.asset.symbol}</span>
                  <span className="truncate text-xs text-muted-foreground">{r.asset.name}</span>
                </span>
                <span className="flex flex-col items-end text-right tabular-nums">
                  <span className={cn("font-medium", apr < 0 && "text-destructive")}>{formatPercent(apr)}</span>
                  <span className={cn("text-xs", roc === null ? "text-muted-foreground" : roc < 0 ? "text-destructive" : "text-positive")}>
                    {roc === null ? "—" : formatPercent(roc)} ROC
                  </span>
                </span>
                <Check aria-hidden="true" className={cn("size-4 shrink-0 text-primary-ink", !isSelected && "invisible")} />
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
