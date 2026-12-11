"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown } from "lucide-react";
import { cn } from "cn";

import { CRITICAL_WARNINGS, WARNING_LABEL } from "@/components/scan/figures";
import { RemoteLogo } from "@/components/remote-logo";
import { StarButton } from "@/components/scanner/parts";
import { VenueIcon } from "@/components/venue-icon";
import { formatPercent } from "@/lib/math";
import { per8hRate, type RouteWarning, type ScanLeg, type ScanMarket, type ScanVenue } from "@/lib/scan-routes";

/** Venue lookup by id; the leg's own id when the venue list lacks it. */
export type VenueLookup = ReadonlyMap<string, ScanVenue>;

export function venueOf(venues: VenueLookup, id: string): { name: string; logo: string | null } {
  return venues.get(id) ?? { name: id, logo: null };
}

/** The id the details region gets, unique per layout (desktop table "d", phone cards "m"). */
export const detailsId = (prefix: string, key: string) => `${prefix}-routes-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

/** The critical warnings (market closed, funding flipped, low liquidity, stale data) as short plain text. */
export function Warnings({ warnings, className }: { warnings: readonly RouteWarning[]; className?: string }) {
  const shown = CRITICAL_WARNINGS.filter((w) => warnings.includes(w));
  if (shown.length === 0) return null;
  return (
    <span className={cn("text-xs text-muted-foreground", className)}>
      <span className="sr-only">Warning: </span>
      {shown.map((w) => WARNING_LABEL[w]).join(" · ")}
    </span>
  );
}

/** Star, logo and symbol on one line (the name for screen readers and on hover), then any warnings. */
export function MarketCell({ market, starred, onStar, children }: { market: ScanMarket; starred: boolean; onStar: () => void; children?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <StarButton starred={starred} symbol={market.asset.symbol} onToggle={onStar} />
      <RemoteLogo src={market.asset.image} size={20} />
      <span className="font-semibold whitespace-nowrap" title={market.asset.name}>
        {market.asset.symbol}
        <span className="sr-only"> ({market.asset.name})</span>
      </span>
      {children}
    </div>
  );
}

/** A signed percentage, green above zero and red below; the sign carries it without colour. */
export function SignedRate({ value, decimals = 1, neutral = false, className }: { value: number; decimals?: number; neutral?: boolean; className?: string }) {
  return (
    <span className={cn("tabular-nums", !neutral && (value > 0 ? "text-positive" : value < 0 ? "text-destructive" : undefined), className)}>
      {formatPercent(value, { signed: true, decimals })}
    </span>
  );
}

/** Funding rates per 8 hours are small: four decimals (0.0100%). */
export const RATE_DECIMALS = 4;

/** A leg's venue (logo and name) and its rate normalised to 8 hours, on one line. */
export function LegVenue({ leg, venues }: { leg: ScanLeg; venues: VenueLookup }) {
  const venue = venueOf(venues, leg.venueId);
  return (
    <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
      <VenueIcon name={venue.name} logo={venue.logo} />
      <span className="truncate">{venue.name}</span>
      <SignedRate value={per8hRate(leg.hourlyRate)} decimals={RATE_DECIMALS} neutral className="text-muted-foreground" />
    </span>
  );
}

/** The neutral button that opens a market's routes. */
export function ViewRoutesButton({
  symbol,
  expanded,
  controls,
  onToggle,
  className,
}: {
  symbol: string;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
      className={cn(
        "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-input px-3 text-sm font-medium whitespace-nowrap hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-md:min-h-11",
        expanded && "bg-muted",
        className
      )}
    >
      View routes<span className="sr-only"> for {symbol}</span>
      <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform motion-reduce:transition-none", expanded && "rotate-180")} />
    </button>
  );
}

/** A column header's sort button: arrows show the active direction. */
export function SortButton({
  label,
  active,
  dir,
  onClick,
}: {
  label: string;
  active: boolean;
  dir: "asc" | "desc";
  onClick: () => void;
}) {
  const Icon = !active ? ArrowUpDown : dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex min-h-8 items-center gap-1 rounded-md px-1 font-medium whitespace-nowrap hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        active ? "text-foreground" : "text-muted-foreground"
      )}
    >
      {label}
      <Icon aria-hidden="true" className={cn("size-3.5", !active && "opacity-50")} />
    </button>
  );
}
