"use client";

import { useSyncExternalStore } from "react";
import { ChevronDown, Star, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { RemoteLogo } from "@/components/remote-logo";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAge, secondsSince } from "@/lib/math";
import { isDataDelayed, type Flag } from "@/lib/scanner-model";

export const FLAG_LABEL: Record<Flag, string> = {
  thinBook: "Thin book",
  fundingFlipped: "Funding flipped",
  marketClosed: "Market closed",
  lowPrecision: "Low precision (venue rounding)",
  checkBeforeTrading: "Check before trading",
};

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

/** "Venues 33 of 33": opens and closes the venue picker. */
export function VenueButton({
  panelId,
  open,
  onToggle,
  shown,
  total,
}: {
  panelId: string;
  open: boolean;
  onToggle: () => void;
  shown: number;
  total: number;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={onToggle}
      className={cn(FIELD, "inline-flex items-center gap-1.5 px-3 text-sm font-medium")}
    >
      <span className="font-normal text-muted-foreground">Venues</span>
      {shown} of {total}
      <ChevronDown aria-hidden="true" className="size-3.5" />
    </button>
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

/** A compact margin picker: the design's field look on a native select (keyboard, screen reader and phone pickers for free). */
export function MarginSelect({
  id,
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  id: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2 text-[13px] text-muted-foreground", className)}>
      <label htmlFor={id}>Margin</label>
      <div className="relative max-w-[300px] min-w-0 flex-1 max-sm:max-w-none">
        <select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={cn(
            FIELD,
            "h-9 w-full min-w-0 appearance-none truncate pr-8 pl-2.5 text-[13px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 max-sm:h-11"
          )}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2" />
      </div>
    </div>
  );
}

export function CoinCell({
  image,
  symbol,
  margin,
  flags,
  starred,
  onStar,
}: {
  image: string;
  symbol: string;
  /** "USDC" or the margin token, shown as "margin: JitoSOL" under the symbol. */
  margin?: string;
  flags?: readonly Flag[];
  starred: boolean;
  onStar: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <StarButton starred={starred} symbol={symbol} onToggle={onStar} />
      <RemoteLogo src={image} size={24} />
      <div>
        <div className="font-semibold">{symbol}</div>
        {margin && <div className="text-xs whitespace-nowrap text-muted-foreground">margin: {margin}</div>}
        {flags?.map((f) => (
          <div key={f} className="mt-0.5 flex items-center gap-1 text-xs whitespace-nowrap text-warning">
            <TriangleAlert aria-hidden="true" className="size-3" strokeWidth={2.5} />
            <span>
              <span className="sr-only">Warning: </span>
              {FLAG_LABEL[f]}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function VenueCell({
  name,
  logo,
  children,
  stacked = false,
}: {
  name: string;
  logo: string | null;
  children?: React.ReactNode;
  /** Put `children` under the name instead of after it. */
  stacked?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      {logo ? (
        <RemoteLogo src={logo} size={24} />
      ) : (
        <span
          aria-hidden="true"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border bg-muted text-xs font-semibold"
        >
          {name[0]}
        </span>
      )}
      {stacked ? (
        <div className="leading-tight">
          <div>{name}</div>
          {children}
        </div>
      ) : (
        <>
          <span>{name}</span>
          {children}
        </>
      )}
    </div>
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

// A shared clock, ticking every 15 seconds, for "Data delayed" notes.
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => {
    now = Date.now();
    for (const l of listeners) l();
  }, 15_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** "Data delayed" once rates are more than 5 minutes old; nothing otherwise. */
export function DataDelayed({ fetchedAt }: { fetchedAt: number }) {
  const current = useSyncExternalStore(
    subscribe,
    () => now,
    () => fetchedAt
  );
  if (!isDataDelayed(fetchedAt, current)) return null;
  return (
    <Badge variant="warning" className="text-[13px]">
      <TriangleAlert aria-hidden="true" />
      Data delayed · updated {formatAge(secondsSince(fetchedAt, current))} ago
    </Badge>
  );
}

export const TH = "px-2 py-2.5 text-left font-medium whitespace-nowrap";
export const TD = "px-2 py-3";
