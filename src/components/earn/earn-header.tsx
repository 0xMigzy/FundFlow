import { ArrowLeft } from "lucide-react";

import { NavLink } from "@/components/nav-link";
import { DataStatus, PageHeader } from "@/components/page-header";
import { PageView } from "@/components/page-view";
import { Skeleton } from "@/components/ui/skeleton";
import { SOURCE_EXPECTED_MS } from "@/lib/earn-view";

/** "Delayed since" once Phoenix's market data is older than its delayed limit (earn-view freshnessOf). */
const STALE_AFTER_MS = Math.max(5 * 60_000, 5 * SOURCE_EXPECTED_MS.market);

/** Earn's page header with the way back to Scan; `fetchedAt` null while the data loads. */
export function EarnHeader({ fetchedAt }: { fetchedAt: number | null }) {
  return (
    <div className="flex flex-col gap-2">
      <NavLink
        href="/scan"
        className="-ml-1 inline-flex min-h-11 w-fit items-center gap-1.5 rounded-md px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-8"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to Scan
      </NavLink>
      <PageHeader
        title="Earn"
        subtitle="Size, check and open one Cash & carry hedge: buy on Jupiter, short on Phoenix."
        status={<DataStatus fetchedAt={fetchedAt} staleAfterMs={STALE_AFTER_MS} label="Phoenix perps" />}
      />
    </div>
  );
}

/** Two columns on desktop (market left, the sticky ticket right); on phones: market summary, ticket, then details. */
export function EarnColumns({ summary, ticket, details }: { summary: React.ReactNode; ticket: React.ReactNode; details: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-[auto_1fr]">
      <div className="min-w-0 lg:col-start-1 lg:row-start-1">{summary}</div>
      {/* Sticky beside the market; scrolls on its own when taller than the window, so Review hedge stays reachable. */}
      <div className="min-w-0 lg:sticky lg:top-24 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto lg:overscroll-contain">
        {ticket}
      </div>
      <div className="flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-start-2">{details}</div>
    </div>
  );
}

/** Earn while its data loads: the same boxes at the same sizes as the loaded page. */
export function EarnSkeleton() {
  return (
    <PageView>
      <EarnHeader fetchedAt={null} />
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
