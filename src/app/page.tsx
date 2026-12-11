import { Suspense } from "react";

import { DataSources } from "@/components/data-sources";
import { OverviewMarket, OverviewMarketSkeleton } from "@/components/overview/overview-market";
import { PageHeading } from "@/components/page-heading";

export default function OverviewPage() {
  return (
    <section aria-labelledby="overview-title" className="mx-auto flex w-full max-w-[960px] flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <PageHeading id="overview-title">Earn funding on Solana with a price-neutral hedge.</PageHeading>
        <p className="text-pretty">Hold a coin and short it at the same time: price moves cancel out, and the short collects funding.</p>
        <DataSources />
      </div>
      <Suspense fallback={<OverviewMarketSkeleton />}>
        <OverviewMarket />
      </Suspense>
    </section>
  );
}
