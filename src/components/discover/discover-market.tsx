import { Suspense } from "react";
import { connection } from "next/server";

import { BiggestMovesList, BiggestMovesSkeleton } from "@/components/discover/biggest-moves";
import { CategoryTabs, type CategoryTab } from "@/components/discover/category-tabs";
import { HowItWorks } from "@/components/discover/how-it-works";
import { MarketDataUnavailable } from "@/components/discover/market-data-unavailable";
import { PickCards } from "@/components/discover/pick-cards";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getDiscoverData, type DiscoverData } from "@/lib/discover";
import { aprDifferencePoints } from "@/lib/math";

async function loadDiscover(): Promise<DiscoverData | null> {
  await connection();
  try {
    return await getDiscoverData();
  } catch (error) {
    console.error("Discover data unavailable:", error);
    return null;
  }
}

function toCategoryTabs(data: DiscoverData): CategoryTab[] {
  return data.categories.map((c) => ({
    name: c.name,
    averageApr: c.averageApr,
    rows: c.top.map((m) => {
      const benchmark = data.benchmarks[m.asset.key] ?? null;
      return {
        key: m.asset.key,
        symbol: m.asset.symbol,
        image: m.asset.image,
        apr: m.apr,
        benchmark,
        gapPoints: benchmark ? aprDifferencePoints(m.apr, benchmark.medianApr) : null,
      };
    }),
  }));
}

/** Picks, categories, moves and the filled-in how-it-works figures. */
export async function DiscoverMarket() {
  const data = await loadDiscover();
  if (!data) {
    return (
      <>
        <MarketDataUnavailable />
        <HowItWorks figures={null} venueLogos={{}} />
      </>
    );
  }
  return (
    <>
      <PickCards
        spotPerp={data.spotPerp}
        spotPerpGrade={data.spotPerpGrade}
        spotRowsEmpty={data.spotRowsEmpty}
        tradfi={data.tradfi}
        benchmarks={data.benchmarks}
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-4">
        <section aria-labelledby="categories-title" className="flex">
          <Card className="flex-1">
            <CardHeader>
              <CardTitle render={<h2 id="categories-title" />}>Where funding is highest</CardTitle>
              <CardDescription>
                Yearly rate shorts are paid on Phoenix, by type of coin, against the market median. Highest first.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CategoryTabs categories={toCategoryTabs(data)} />
            </CardContent>
          </Card>
        </section>
        <section aria-labelledby="moves-title" className="flex">
          <Card className="flex-1">
            <CardHeader>
              <CardTitle render={<h2 id="moves-title" />}>Biggest moves today</CardTitle>
              <CardDescription>Phoenix funding rates that changed the most in the last 24 hours.</CardDescription>
            </CardHeader>
            <CardContent>
              <Suspense fallback={<BiggestMovesSkeleton />}>
                <BiggestMovesList />
              </Suspense>
            </CardContent>
          </Card>
        </section>
      </div>
      <HowItWorks figures={data.how} venueLogos={data.logos} />
    </>
  );
}

function SectionSkeleton({ rows }: { rows: number }) {
  return (
    <Card className="flex-1">
      <CardHeader>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-2.5">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-4 flex-1" />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** Same shape as DiscoverMarket while the data loads. */
export function DiscoverMarketSkeleton() {
  return (
    <div aria-busy="true" className="contents">
      <span className="sr-only" role="status">
        Loading funding rates…
      </span>
      <ul aria-hidden="true" className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4">
        {[0, 1].map((i) => (
          <li key={i} className="flex">
            <Card variant="featured" className="flex-1 gap-3 px-6">
              <Skeleton className="h-4 w-28" />
              <div className="flex items-center gap-2.5">
                <Skeleton className="size-8 rounded-full" />
                <Skeleton className="h-6 w-40" />
              </div>
              <Skeleton className="h-9 w-56 max-w-full" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-9 w-40" />
            </Card>
          </li>
        ))}
      </ul>
      <div aria-hidden="true" className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-4">
        <SectionSkeleton rows={4} />
        <SectionSkeleton rows={3} />
      </div>
      <HowItWorks figures={null} venueLogos={{}} />
    </div>
  );
}
