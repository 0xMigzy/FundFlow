import { Suspense } from "react";

import {
  DiscoverMarket,
  DiscoverMarketSkeleton,
  VenueChips,
  VenueChipsSkeleton,
} from "@/components/discover/discover-market";
import { PageHeading } from "@/components/page-heading";

export default function DiscoverPage() {
  return (
    <section aria-labelledby="discover-title" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <PageHeading id="discover-title">Discover</PageHeading>
        <p className="max-w-[880px] text-pretty text-muted-foreground">
          <b className="font-semibold text-foreground">Find, open and track funding trades on Solana.</b> You approve
          every trade.
        </p>
        <Suspense fallback={<VenueChipsSkeleton />}>
          <VenueChips />
        </Suspense>
      </div>
      <Suspense fallback={<DiscoverMarketSkeleton />}>
        <DiscoverMarket />
      </Suspense>
    </section>
  );
}
