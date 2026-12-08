"use client";

import { useSyncExternalStore } from "react";
import { Check, ChevronDown, Star, TriangleAlert } from "lucide-react";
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
  borrowFee: "Plus borrow fee",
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
  className,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
}) {
  return (
    <>
      <label className="sr-only" htmlFor={id}>
        Search assets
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

export type VenueOption = { id: string; name: string; logo: string | null };

/** "Venues 4 of 4": opens and closes the VenuePanel. */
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

/** Venue toggles with logos, full width under the filter buttons. */
export function VenuePanel({
  id,
  venues,
  off,
  onChange,
}: {
  id: string;
  venues: readonly VenueOption[];
  off: readonly string[];
  onChange: (off: string[]) => void;
}) {
  return (
    <div
      id={id}
      role="group"
      aria-label="Venues to show"
      className="flex basis-full flex-wrap items-center gap-1.5 rounded-[14px] border bg-card p-3 shadow-sm"
    >
      {venues.map((v) => {
        const on = !off.includes(v.id);
        return (
          <button
            key={v.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? [...off, v.id] : off.filter((x) => x !== v.id))}
            className={cn(
              "inline-flex min-h-8 items-center gap-1.5 rounded-lg border py-[3px] pr-2.5 pl-1 text-[13px] font-medium max-sm:min-h-11",
              on ? "border-muted bg-muted text-foreground" : "border-input bg-card text-muted-foreground"
            )}
          >
            {v.logo ? (
              <RemoteLogo src={v.logo} size={20} className={on ? undefined : "opacity-45"} />
            ) : (
              <span
                aria-hidden="true"
                className="inline-flex size-5 items-center justify-center rounded-full bg-muted text-[11px]"
              >
                {v.name[0]}
              </span>
            )}
            {v.name}
          </button>
        );
      })}
      <button
        type="button"
        onClick={() => onChange([])}
        className="ml-auto min-h-8 rounded-md px-1 text-[13px] font-semibold text-accent-foreground max-sm:min-h-11"
      >
        Show all
      </button>
    </div>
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

export function FlagChips({
  flags,
  hidden,
  onChange,
}: {
  flags: readonly Flag[];
  hidden: readonly Flag[];
  onChange: (hidden: Flag[]) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Hide flagged rows"
      className="flex basis-full flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground"
    >
      <span aria-hidden="true">Hide flagged</span>
      {flags.map((f) => {
        const on = hidden.includes(f);
        return (
          <button
            key={f}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? hidden.filter((h) => h !== f) : [...hidden, f])}
            className={cn(
              "inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border border-input px-3 py-[3px] text-[13px] max-sm:min-h-11",
              on ? "bg-muted text-foreground" : "bg-card text-muted-foreground"
            )}
          >
            {on && <Check aria-hidden="true" className="size-3" strokeWidth={3} />}
            {FLAG_LABEL[f]}
          </button>
        );
      })}
    </div>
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

export function CoinCell({
  image,
  symbol,
  flags,
  starred,
  onStar,
}: {
  image: string;
  symbol: string;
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
