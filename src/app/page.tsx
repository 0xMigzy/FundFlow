import { Suspense } from "react";

import {
  EarnHero,
  EarnHeroSkeleton,
  EarnMarket,
  EarnMarketSkeleton,
  VenueChips,
  VenueChipsSkeleton,
} from "@/components/earn/earn-market";
import { HedgeHoldings } from "@/components/earn/hedge-holdings";
import { PageHeading } from "@/components/page-heading";
import { RiskLine } from "@/components/risk-line";

export default function EarnPage() {
  return (
    <section aria-labelledby="earn-title" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <PageHeading id="earn-title">Earn</PageHeading>
        <p className="max-w-[880px] text-pretty text-muted-foreground">
          Find, open and track price-neutral yield from funding and staking. CoinGecko checks every opportunity.
        </p>
        <Suspense fallback={<VenueChipsSkeleton />}>
          <VenueChips />
        </Suspense>
      </div>
      <div className="flex flex-col gap-3">
        <Suspense fallback={<EarnHeroSkeleton />}>
          <EarnHero />
        </Suspense>
        <RiskLine />
      </div>
      <HedgeHoldings />
      <Suspense fallback={<EarnMarketSkeleton />}>
        <EarnMarket />
      </Suspense>
    </section>
  );
}
