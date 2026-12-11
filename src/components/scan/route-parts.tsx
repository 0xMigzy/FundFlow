"use client";

import { ArrowDown, ArrowDownUp, ArrowUp, ArrowUpDown, ChevronDown, Clock, Droplets, History, Moon, type LucideIcon } from "lucide-react";
import { cn } from "cn";

import { WARNING_LABEL, sourceLabel } from "@/components/scan/figures";
import { RemoteLogo } from "@/components/remote-logo";
import { StarButton } from "@/components/scanner/parts";
import { VenueIcon } from "@/components/venue-icon";
import { formatPercent } from "@/lib/math";
import { per8hRate, type RouteWarning, type ScanLeg, type ScanMarket, type ScanVenue } from "@/lib/scan-routes";

const WARNING_ICON: Record<RouteWarning, LucideIcon> = {
  marketClosed: Moon,
  fundingFlipped: ArrowDownUp,
  lowLiquidity: Droplets,
  staleData: Clock,
  limitedHistory: History,
};

/** Venue lookup by id; the leg's own id when the venue list lacks it. */
export type VenueLookup = ReadonlyMap<string, ScanVenue>;

export function venueOf(venues: VenueLookup, id: string): { name: string; logo: string | null } {
  return venues.get(id) ?? { name: id, logo: null };
}

/** The id the details region gets, unique per layout (desktop table "d", phone cards "m"). */
export const detailsId = (prefix: string, key: string) => `${prefix}-routes-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

/** Critical warnings, each with its own icon so colour isn't the only signal. */
export function Warnings({ warnings, className }: { warnings: readonly RouteWarning[]; className?: string }) {
  if (warnings.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-x-2.5 gap-y-0.5", className)}>
      {warnings.map((w) => {
        const Icon = WARNING_ICON[w];
        return (
          <li key={w} className="flex items-center gap-1 text-xs whitespace-nowrap text-warning">
            <Icon aria-hidden="true" className="size-3" strokeWidth={2.5} />
            <span>
              <span className="sr-only">Warning: </span>
              {WARNING_LABEL[w]}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Star, logo, symbol and name. */
export function MarketCell({
  market,
  starred,
  onStar,
  children,
}: {
  market: ScanMarket;
  starred: boolean;
  onStar: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <StarButton starred={starred} symbol={market.asset.symbol} onToggle={onStar} />
      <RemoteLogo src={market.asset.image} size={24} />
      <div className="min-w-0">
        <div className="font-semibold">{market.asset.symbol}</div>
        <div className="truncate text-xs text-muted-foreground">{market.asset.name}</div>
        {children}
      </div>
    </div>
  );
}

/** A signed percentage, green above zero and red below; the sign carries it without colour. */
export function SignedRate({ value, decimals = 1, neutral = false, className }: { value: number; decimals?: number; neutral?: boolean; className?: string }) {
  return (
    <span className={cn("font-mono tabular-nums", !neutral && (value > 0 ? "text-positive" : value < 0 ? "text-destructive" : undefined), className)}>
      {formatPercent(value, { signed: true, decimals })}
    </span>
  );
}

/** Funding rates per 8 hours are small: four decimals (0.0100%). */
export const RATE_DECIMALS = 4;

/** A leg's venue (logo and name) with its normalised rate per 8h and the rate's source beneath. */
export function LegVenue({ leg, venues, compact = false }: { leg: ScanLeg; venues: VenueLookup; compact?: boolean }) {
  const venue = venueOf(venues, leg.venueId);
  return (
    <div className="flex min-w-0 items-start gap-2">
      <VenueIcon name={venue.name} logo={venue.logo} className="mt-0.5 sm:mt-[3px]" />
      <div className="min-w-0">
        <div className="truncate font-medium">{venue.name}</div>
        <div className={cn("flex flex-wrap items-baseline gap-x-1.5 text-[13px] text-muted-foreground", compact && "flex-col gap-0")}>
          <span>
            <SignedRate value={per8hRate(leg.hourlyRate)} decimals={RATE_DECIMALS} neutral className="text-foreground" />
            <span className="text-xs"> / 8h</span>
          </span>
          <span className="text-xs whitespace-nowrap">{sourceLabel(leg.source, venue.name)}</span>
        </div>
      </div>
    </div>
  );
}

/** The primary purple button that opens a market's routes. */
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
        "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium whitespace-nowrap text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-md:min-h-11",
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
