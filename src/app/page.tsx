import type { Metadata } from "next";
import { cache, Suspense } from "react";
import { connection } from "next/server";

import { FeaturedOpportunity, FeaturedSkeleton } from "@/components/overview/featured-opportunity";
import { Hero } from "@/components/overview/hero";
import { HowItWorks } from "@/components/overview/how-it-works";
import { PayingStat, PayingStatSkeleton } from "@/components/overview/paying-stat";
import { StrategyCards } from "@/components/overview/strategy-cards";
import { PageView } from "@/components/page-view";
import type { EarnData } from "@/lib/earn-view";
import { featuredCarry, pickFeatured } from "@/lib/featured";
import { getEarnData } from "@/lib/market-data";
import { getScanWire } from "@/lib/scan-data";
import { decodeScanData, type ScanData } from "@/lib/scan-routes";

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
        paying={
          <Suspense fallback={<PayingStatSkeleton />}>
            <Paying />
          </Suspense>
        }
      />
      <StrategyCards />
      <HowItWorks />
    </PageView>
  );
}

/** Logs a source that failed and lets the page render without it: the client retries and says so if that fails too. */
function unavailable(label: string) {
  return (error: unknown) => {
    console.error(`${label} unavailable:`, error instanceof Error ? error.message : error);
    return null;
  };
}

/** Earn's rows and the server's clock, read once per request for the hero's count and the featured card. */
const loadEarn = cache(async (): Promise<{ earn: EarnData | null; renderedAt: number }> => {
  await connection();
  const earn = await getEarnData().catch(unavailable("Overview market data"));
  return { earn, renderedAt: Date.now() };
});

async function Paying() {
  const { earn, renderedAt } = await loadEarn();
  return <PayingStat initial={earn} renderedAt={renderedAt} />;
}

async function Featured() {
  const { earn, renderedAt } = await loadEarn();
  // Scan's routes only when no Cash & carry market pays; only the pick is sent to the browser. Not checked
  // for staleness here: the browser's first fetch does that (phoenixStale).
  let fallback = null;
  if (!earn || !featuredCarry(earn, renderedAt, false)) {
    const scan: ScanData | null = await getScanWire().then(decodeScanData, unavailable("Overview scan data"));
    fallback = pickFeatured(earn, scan, renderedAt, false);
  }
  return <FeaturedOpportunity initialEarn={earn} initialFallback={fallback} renderedAt={renderedAt} />;
}
