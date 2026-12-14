"use client";

import { ArrowLeft } from "lucide-react";

import { carryLiveSources, pendingSources } from "@/components/live-sources";
import { LiveStatus, type LiveSource } from "@/components/live-status";
import { NavLink } from "@/components/nav-link";
import { PageHeader } from "@/components/page-header";
import { PageView } from "@/components/page-view";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/components/use-polled-data";
import type { SourceFreshness } from "@/lib/earn-view";

/** Before Earn's data arrives: its main source, not yet fetched. */
const LOADING: readonly LiveSource[] = [{ name: "Phoenix funding and prices", state: null }];

/**
 * Earn's page header with the way back to Scan and the live status of Phoenix's
 * market data, Jupiter's quotes and the stored history; `freshness` null while
 * the data loads, `settled` once it's been checked on this client (PolledState).
 */
export function EarnHeader({ freshness, settled }: { freshness: SourceFreshness | null; settled: boolean }) {
  const now = useNow(freshness?.market ?? 0);
  const sources = freshness ? carryLiveSources(freshness, now) : LOADING;
  return (
    <div className="flex flex-col gap-2">
      <NavLink
        href="/scan"
        className="-ml-1 inline-flex min-h-11 w-fit items-center gap-1.5 rounded-md px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-8"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to Scan
      </NavLink>
      <PageHeader title="Earn" subtitle="Size, check and open a Cash & carry hedge" status={<LiveStatus sources={settled ? sources : pendingSources(sources)} />} />
    </div>
  );
}

/** Two columns on desktop (market left, the sticky ticket right); on phones: market summary, ticket, then details. */
export function EarnColumns({ summary, ticket, details }: { summary: React.ReactNode; ticket: React.ReactNode; details: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-[auto_1fr]">
      <div className="min-w-0 lg:col-start-1 lg:row-start-1">{summary}</div>
      <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-stretch">{ticket}</div>
      <div className="flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-start-2">{details}</div>
    </div>
  );
}

/** Earn while its data loads: the same boxes at the same sizes as the loaded page. */
export function EarnSkeleton() {
  return (
    <PageView>
      <EarnHeader freshness={null} settled={false} />
      <EarnColumns
        summary={
          <div aria-hidden="true" className="flex h-[300px] flex-col gap-4 rounded-lg border bg-card p-5">
            <Skeleton className="h-12 w-full max-w-sm" />
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-32 w-full" />
          </div>
        }
        ticket={<div aria-hidden="true" className="h-[820px] rounded-lg border bg-card" />}
        details={<div aria-hidden="true" className="h-[370px] rounded-lg border bg-card" />}
      />
    </PageView>
  );
}
