import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { FeaturedOpportunity, FeaturedSkeleton } from "@/components/overview/featured-opportunity";
import { Hero } from "@/components/overview/hero";
import { HowItWorks } from "@/components/overview/how-it-works";
import { StrategyCards } from "@/components/overview/strategy-cards";
import { PageView } from "@/components/page-view";
import type { EarnData } from "@/lib/earn-view";
import { getEarnData } from "@/lib/market-data";

export const metadata: Metadata = { title: { absolute: "FundFlow · Capture funding. Hedge your exposure." } };

/** Overview: what FundFlow does, its two strategies, one live featured market and how it works. */
export default function OverviewPage() {
  return (
    <PageView className="mx-auto flex w-full max-w-[1200px] flex-col gap-12 max-sm:gap-10">
      <Hero
        featured={
          <Suspense fallback={<FeaturedSkeleton />}>
            <Featured />
          </Suspense>
        }
      />
      <StrategyCards />
      <HowItWorks />
    </PageView>
  );
}

async function Featured() {
  await connection();
  let data: EarnData | null = null;
  try {
    data = await getEarnData();
  } catch (error) {
    // The card still renders; the client retries and says so if that fails too.
    console.error("Overview market data unavailable:", error instanceof Error ? error.message : error);
  }
  return <FeaturedOpportunity initial={data} />;
}
