"use client";

import { Star } from "lucide-react";
import { cn } from "cn";

import { Skeleton } from "@/components/ui/skeleton";

/** Bordered control height and look shared by the filter row (design: 36px, 44px on phones). */
export const FIELD =
  "min-h-9 rounded-lg border border-input bg-card shadow-xs max-sm:min-h-11";

// ---------------------------------------------------------------------------
// Filters

export function SearchField({
  id,
  value,
  onChange,
  placeholder,
  label = "Search assets",
  className,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label?: string;
  className?: string;
}) {
  return (
    <>
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className={cn(
          FIELD,
          "h-9 px-3 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:h-11 max-sm:w-full max-sm:basis-full",
          className
        )}
      />
    </>
  );
}

export function WatchlistToggle({ on, count, onChange }: { on: boolean; count: number; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={cn(FIELD, "inline-flex items-center gap-1.5 px-3 text-sm font-medium", on && "bg-muted")}
    >
      <Star aria-hidden="true" className="size-[15px]" fill={on ? "currentColor" : "none"} />
      Watchlist only <span className="font-normal text-muted-foreground">{count}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Rows

export function StarButton({ starred, symbol, onToggle }: { starred: boolean; symbol: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={starred}
      onClick={onToggle}
      // 28px to the eye, 44px to a finger.
      className={cn(
        "relative inline-flex size-7 shrink-0 items-center justify-center rounded-md after:absolute after:-inset-2",
        starred ? "text-warning" : "text-muted-foreground"
      )}
    >
      <Star aria-hidden="true" className="size-4" fill={starred ? "currentColor" : "none"} strokeLinejoin="round" />
      <span className="sr-only">Watch {symbol}</span>
    </button>
  );
}

/** Outline link to a venue's market page, in a new tab. */
export function TradeLink({
  href,
  children,
  srText,
  className,
}: {
  href: string;
  children: React.ReactNode;
  srText: string;
  className?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        // Design: 36px min-height plus borders (content-box), so 38px.
        "inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg border border-input px-3 font-medium whitespace-nowrap hover:bg-muted max-sm:min-h-11",
        className
      )}
    >
      {children}
      <span className="sr-only">: {srText}, opens in a new tab</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}

// ---------------------------------------------------------------------------
// States

/** Rows of shimmering bars while rates load (design: five rows in a card). */
export function ScannerSkeleton() {
  return (
    <div className="flex flex-col gap-[18px] rounded-[14px] border bg-card px-4 py-[18px] shadow-sm">
      <span className="sr-only" role="status">
        Loading rates from CoinGecko
      </span>
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} aria-hidden="true" className="flex items-center gap-4">
          <Skeleton className="size-6 rounded-full" />
          <Skeleton className="h-3.5 w-[18%]" />
          <Skeleton className="h-3.5 w-[14%]" />
          <Skeleton className="h-3.5 flex-1" />
          <Skeleton className="h-8 w-24 rounded-lg" />
        </div>
      ))}
    </div>
  );
}

export function EmptyResults({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-[14px] border border-dashed border-input bg-card p-5 text-center text-muted-foreground">
      {children}
    </p>
  );
}
