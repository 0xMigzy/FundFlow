import { Suspense } from "react";

import {
  DiscoverMarket,
  DiscoverMarketSkeleton,
  VenueChips,
  VenueChipsSkeleton,
} from "@/components/discover/discover-market";
import { HedgeHoldings } from "@/components/discover/hedge-holdings";
import { PageHeading } from "@/components/page-heading";

export default function DiscoverPage() {
  return (
    <section aria-labelledby="discover-title" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <PageHeading id="discover-title">Discover</PageHeading>
        <p className="max-w-[880px] text-pretty text-muted-foreground">
          <b className="font-semibold text-foreground">Get paid funding on Solana, without betting on price.</b>
        </p>
        <Suspense fallback={<VenueChipsSkeleton />}>
          <VenueChips />
        </Suspense>
      </div>
      <HedgeHoldings />
      <Suspense fallback={<DiscoverMarketSkeleton />}>
        <DiscoverMarket />
      </Suspense>
    </section>
  );
}
