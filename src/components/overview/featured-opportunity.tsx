"use client";

import { ArrowRight } from "lucide-react";
import { cn } from "cn";

import { useEarnData } from "@/components/earn/use-earn-data";
import { GradeBadge } from "@/components/grade-badge";
import { Tag } from "@/components/market-table";
import { NavLink } from "@/components/nav-link";
import { RemoteLogo } from "@/components/remote-logo";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/components/use-polled-data";
import { CASH_CARRY_MIN_APR, EXAMPLE_HOLD_DAYS, featuredRow, fundingAprOf, fundingBasisLabel, netRocOf, type EarnData } from "@/lib/earn-view";
import { formatAge, formatPercent, secondsSince } from "@/lib/math";
import { earnHref } from "@/lib/overview-model";

const CARD = "flex flex-col gap-5 rounded-lg border bg-card p-6 shadow-sm max-sm:p-5";

/**
 * One live Cash & carry market, picked by featuredRow from Phoenix's current
 * data (at least 5% funding APR, open, not just flipped, net positive over the
 * 7-day example); when none qualifies it says so instead of showing one.
 */
export function FeaturedOpportunity({ initial }: { initial: EarnData | null }) {
  const earn = useEarnData(initial);
  const data = earn.data;
  const now = useNow(data?.fetchedAt ?? 0);
  const row = data ? featuredRow(data.rows) : null;

  if (!data) {
    return earn.error ? (
      <section aria-labelledby="featured-title" className={CARD}>
        <Heading />
        <p role="alert" className="text-sm text-muted-foreground">
          Market data isn&apos;t available right now.
        </p>
        <button
          type="button"
          onClick={earn.refresh}
          disabled={earn.refreshing}
          className={cn(buttonVariants({ variant: "outline" }), "h-11 self-start")}
        >
          Try again
        </button>
      </section>
    ) : (
      <FeaturedSkeleton />
    );
  }

  const updated = (
    <p className="text-xs text-muted-foreground tabular-nums">
      Phoenix data, updated{" "}
      <time dateTime={new Date(data.fetchedAt).toISOString()} suppressHydrationWarning>
        {formatAge(secondsSince(data.fetchedAt, now))}
      </time>{" "}
      ago
    </p>
  );

  if (!row) {
    return (
      <section aria-labelledby="featured-title" className={CARD}>
        <Heading />
        <p className="text-pretty text-muted-foreground">
          No market pays at least {formatPercent(CASH_CARRY_MIN_APR, { decimals: 0 })} funding with a positive return over a{" "}
          {EXAMPLE_HOLD_DAYS}-day example right now. Funding changes every hour.
        </p>
        <NavLink href="/scan?tab=carry" className={cn(buttonVariants({ variant: "outline" }), "h-11 self-start")}>
          Browse every market
        </NavLink>
        {updated}
      </section>
    );
  }

  const roc = netRocOf(row);
  return (
    <section aria-labelledby="featured-title" className={cn(CARD, "animate-in duration-300 fade-in")}>
      <Heading />
      <div className="flex items-center gap-3">
        <RemoteLogo src={row.asset.image} size={40} className="size-10" />
        <div className="flex min-w-0 flex-col">
          <p className="flex items-center gap-2 text-xl font-semibold">
            {row.asset.symbol}
            <Tag>{row.category}</Tag>
          </p>
          <p className="truncate text-[13px] text-muted-foreground">Buy on Jupiter · short on Phoenix</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-4">
        <div>
          <dt className="text-[13px] text-muted-foreground">Funding APR</dt>
          <dd className="text-[28px] leading-tight font-semibold tabular-nums">{formatPercent(fundingAprOf(row))}</dd>
          <dd className="text-xs text-muted-foreground">{fundingBasisLabel(row) === "now" ? "Current rate" : `${fundingBasisLabel(row)} average, on the short`}</dd>
        </div>
        <div>
          <dt className="text-[13px] text-muted-foreground">Est. net return on capital</dt>
          <dd className={cn("text-[28px] leading-tight font-semibold tabular-nums", roc !== null && roc >= 0 ? "text-positive" : "text-destructive")}>
            {roc === null ? "—" : formatPercent(roc)}
          </dd>
          <dd className="text-xs text-muted-foreground">Yearly, after fees, {EXAMPLE_HOLD_DAYS}-day example at 1×</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <span className="inline-flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Risk</span>
          <GradeBadge state={row} labels="risk" />
        </span>
        <NavLink href={earnHref(row.asset.symbol)} className={cn(buttonVariants(), "group h-11 gap-2 px-5")}>
          Earn<span className="sr-only"> on {row.asset.symbol}</span>
          <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
        </NavLink>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-xs text-pretty text-muted-foreground">
          Estimates, not a promise: funding changes every hour and can turn negative. A {formatPercent(fundingAprOf(row), { decimals: 0 })} funding APR is earned on
          the short; capital also covers the spot and margin.
        </p>
        {updated}
      </div>
    </section>
  );
}

function Heading() {
  return (
    <h2 id="featured-title" className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
      Featured cash &amp; carry
    </h2>
  );
}

/** The card's box while the market data loads. */
export function FeaturedSkeleton() {
  return (
    <div aria-hidden="true" className={cn(CARD, "h-[372px]")}>
      <Skeleton className="h-3.5 w-40" />
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-full" />
        <Skeleton className="h-6 w-32" />
      </div>
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-11 w-full" />
    </div>
  );
}
