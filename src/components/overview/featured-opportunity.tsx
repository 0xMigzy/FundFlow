"use client";

import { ArrowRight } from "lucide-react";
import { cn } from "cn";

import { useEarnData } from "@/components/earn/use-earn-data";
import { GradeBadge } from "@/components/grade-badge";
import { Tag } from "@/components/market-table";
import { NavLink } from "@/components/nav-link";
import { RemoteLogo } from "@/components/remote-logo";
import { carryRiskIssues, routeRiskIssues } from "@/components/scan/figures";
import { useScanData } from "@/components/scan/use-scan-data";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/components/use-polled-data";
import { breakEvenLabel, fundingAprOf, fundingBasisLabel, netRocOf, type EarnData } from "@/lib/earn-view";
import { carryHistoryHours, featuredCarry, pickFeatured, routeHref, type Featured, type FeaturedRoute } from "@/lib/featured";
import { formatAge, formatPercent, secondsSince } from "@/lib/math";
import { earnHref } from "@/lib/overview-model";
import type { ScannerAsset, SpotRow } from "@/lib/scanner-model";

const CARD = "flex flex-col gap-5 rounded-lg border bg-card p-6 shadow-sm max-sm:p-5";
const FIGURE = "text-[28px] leading-tight font-semibold tabular-nums";

/**
 * Overview's featured market, kept live: the best paying Cash & carry market
 * (Earn's data, polled); when there's none, or Phoenix's data is stale, the
 * best perp-to-perp route (Scan's data, fetched only then); else neither
 * (src/lib/featured.ts pickFeatured). `initialFallback` is the server's pick
 * when it found no Cash & carry market, shown until Scan's data arrives;
 * `renderedAt` is the server's clock, so the first paint matches it.
 */
export function FeaturedOpportunity({
  initialEarn,
  initialFallback,
  renderedAt,
}: {
  initialEarn: EarnData | null;
  initialFallback: Featured | null;
  renderedAt: number;
}) {
  const earn = useEarnData(initialEarn);
  const now = useNow(renderedAt);
  const row = earn.data ? featuredCarry(earn.data, now) : null;
  if (earn.data && row) return <FeaturedCard featured={{ kind: "carry", row, fetchedAt: earn.data.fetchedAt }} now={now} />;
  if (!earn.data && !earn.error && !initialFallback) return <FeaturedSkeleton />;
  return <PerpFallback earn={earn.data} earnError={earn.error !== null} refreshEarn={earn.refresh} initial={initialFallback} now={now} />;
}

/** No Cash & carry market to feature: Scan's routes, polled only while this shows. */
function PerpFallback({
  earn,
  earnError,
  refreshEarn,
  initial,
  now,
}: {
  earn: EarnData | null;
  earnError: boolean;
  refreshEarn: () => void;
  initial: Featured | null;
  now: number;
}) {
  const scan = useScanData(null);
  const featured = pickFeatured(earn, scan.data, now) ?? (initial?.kind === "carry" ? null : initial);
  if (featured) return <FeaturedCard featured={featured} now={now} />;
  if (scan.error !== null || (scan.data && earnError)) {
    return (
      <section aria-labelledby="featured-title" className={CARD}>
        <Heading>Featured market</Heading>
        <p role="alert" className="text-sm text-muted-foreground">
          Market data isn’t available right now. Try again in a moment.
        </p>
        <button
          type="button"
          onClick={() => {
            scan.refresh();
            if (!earn) refreshEarn();
          }}
          disabled={scan.refreshing}
          className={cn(buttonVariants({ variant: "outline" }), "h-11 self-start")}
        >
          Try again
        </button>
      </section>
    );
  }
  return <FeaturedSkeleton />;
}

/**
 * The featured card for one pick, from props only: (A) a Cash & carry market,
 * (B) a perp-to-perp route, (C) neither. `now` (ms) dates the freshness line.
 */
export function FeaturedCard({ featured, now }: { featured: Featured; now: number }) {
  switch (featured.kind) {
    case "carry":
      return <CarryCard row={featured.row} updated={<Updated source="Phoenix" at={featured.fetchedAt} now={now} />} />;
    case "perp":
      return (
        <PerpCard
          route={featured.route}
          carryUnavailable={featured.carryUnavailable}
          updated={<Updated source="Venue" at={featured.fetchedAt} now={now} />}
        />
      );
    case "none":
      return (
        <section aria-labelledby="featured-title" className={CARD}>
          <Heading>Featured market</Heading>
          <p className="text-pretty text-muted-foreground">
            {featured.carryUnavailable
              ? "Phoenix data isn’t up to date and no perp-to-perp route pays right now."
              : "No market pays after fees right now."}{" "}
            Funding changes every hour.
          </p>
          <NavLink href="/scan" className={cn(buttonVariants({ variant: "outline" }), "h-11 self-start")}>
            View markets
          </NavLink>
          <Updated source="Venue" at={featured.fetchedAt} now={now} />
        </section>
      );
  }
}

function CarryCard({ row, updated }: { row: SpotRow; updated: React.ReactNode }) {
  const roc = netRocOf(row);
  const basis = fundingBasisLabel(row);
  return (
    <section aria-labelledby="featured-title" className={cn(CARD, "animate-in duration-300 fade-in")}>
      <Heading>Featured cash &amp; carry</Heading>
      <Market asset={row.asset} tag={row.category} legs="Buy on Jupiter · short on Phoenix" />
      <dl className="grid grid-cols-2 gap-4">
        <div>
          <dt className="text-[13px] text-muted-foreground">Funding APR</dt>
          <dd className={FIGURE}>{formatPercent(fundingAprOf(row))}</dd>
          <dd className="text-xs text-muted-foreground">{basis === "now" ? "Current rate" : `${basis} average, on the short`}</dd>
        </div>
        <div>
          <dt className="text-[13px] text-muted-foreground">Est. net ROC (7-day example)</dt>
          <dd className={cn(FIGURE, roc !== null && roc >= 0 ? "text-positive" : "text-destructive")}>{roc === null ? "—" : formatPercent(roc)}</dd>
          <dd className="text-xs text-muted-foreground">Yearly, after fees, at 1×</dd>
        </div>
        <div className="col-span-2 flex items-baseline gap-2 text-sm">
          <dt className="text-muted-foreground">Break-even</dt>
          <dd className="tabular-nums">{breakEvenLabel(row)}</dd>
        </div>
      </dl>
      <Footer
        risk={<GradeBadge state={row} labels="risk" issues={carryRiskIssues(row)} historyHours={carryHistoryHours(row)} />}
        href={earnHref(row.asset.symbol)}
        action="Earn"
        target={`on ${row.asset.symbol}`}
      />
      <div className="flex flex-col gap-1">
        <p className="text-xs text-pretty text-muted-foreground">
          Estimates only. Funding changes every hour and can turn negative. The {formatPercent(fundingAprOf(row), { decimals: 0 })} APR is earned on
          the short; your capital also covers the spot and margin.
        </p>
        {updated}
      </div>
    </section>
  );
}

function PerpCard({ route: featured, carryUnavailable, updated }: { route: FeaturedRoute; carryUnavailable: boolean; updated: React.ReactNode }) {
  const { route } = featured;
  return (
    <section aria-labelledby="featured-title" className={cn(CARD, "animate-in duration-300 fade-in")}>
      <div className="flex flex-col gap-1">
        <Heading>Featured perp to perp</Heading>
        <p className="text-sm text-pretty text-muted-foreground">
          {carryUnavailable ? "Phoenix data isn’t up to date, so no cash & carry market is featured." : "No cash & carry market pays after fees right now."}
        </p>
      </div>
      <Market asset={featured.asset} legs={`Long ${featured.longVenue} · Short ${featured.shortVenue}`} />
      <dl>
        <dt className="text-[13px] text-muted-foreground">Gross APR</dt>
        <dd className={FIGURE}>{formatPercent(route.grossApr)}</dd>
        <dd className="text-xs text-muted-foreground">Gross, per leg, before fees</dd>
      </dl>
      <Footer
        risk={<GradeBadge state={route} labels="risk" issues={routeRiskIssues(route.warnings)} historyHours={featured.historyHours} />}
        href={routeHref(featured.marketKey)}
        action="View route"
        target={`for ${featured.asset.symbol}`}
      />
      <div className="flex flex-col gap-1">
        <p className="text-xs text-pretty text-muted-foreground">
          Estimates only. Funding changes every hour and can turn negative. Perp to perp is view only: you open both legs on the venues.
        </p>
        {updated}
      </div>
    </section>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <h2 id="featured-title" className="text-sm font-medium text-muted-foreground">
      {children}
    </h2>
  );
}

/** Logo, symbol and name, an optional tag, and the legs line under them. */
function Market({ asset, tag, legs }: { asset: ScannerAsset; tag?: string; legs: string }) {
  return (
    <div className="flex items-center gap-3">
      <RemoteLogo src={asset.image} size={40} className="size-10" />
      <div className="flex min-w-0 flex-col">
        <p className="flex min-w-0 items-baseline gap-2">
          <span translate="no" className="shrink-0 text-xl font-semibold">
            {asset.symbol}
          </span>
          <span translate="no" className="truncate text-sm text-muted-foreground">
            {asset.name}
          </span>
          {tag && <Tag className="self-center">{tag}</Tag>}
        </p>
        <p className="truncate text-[13px] text-muted-foreground">{legs}</p>
      </div>
    </div>
  );
}

/** Risk on the left, the card's one primary action on the right. */
function Footer({ risk, href, action, target }: { risk: React.ReactNode; href: string; action: string; target: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      <span className="inline-flex min-w-0 items-center gap-2 text-sm">
        <span className="text-muted-foreground">Risk</span>
        {risk}
      </span>
      <NavLink href={href} className={cn(buttonVariants(), "group h-11 gap-2 px-5")}>
        {action}
        <span className="sr-only"> {target}</span>
        <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
      </NavLink>
    </div>
  );
}

/** "Phoenix data, updated 12s ago". */
function Updated({ source, at, now }: { source: "Phoenix" | "Venue"; at: number; now: number }) {
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {source} data, updated{" "}
      <time dateTime={new Date(at).toISOString()} suppressHydrationWarning>
        {formatAge(secondsSince(at, now))}
      </time>{" "}
      ago
    </p>
  );
}

/** The card's box while the market data loads. */
export function FeaturedSkeleton() {
  return (
    <div role="status" className={cn(CARD, "h-[372px]")}>
      <span className="sr-only">Loading the featured market…</span>
      <Skeleton aria-hidden="true" className="h-3.5 w-40" />
      <div aria-hidden="true" className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-full" />
        <Skeleton className="h-6 w-32" />
      </div>
      <Skeleton aria-hidden="true" className="h-16 w-full" />
      <Skeleton aria-hidden="true" className="h-11 w-full" />
    </div>
  );
}
