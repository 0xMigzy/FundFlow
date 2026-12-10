import { Suspense } from "react";
import { connection } from "next/server";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { BiggestMovesList, BiggestMovesSkeleton } from "@/components/earn/biggest-moves";
import { CategoryTabs, type CategoryTab } from "@/components/earn/category-tabs";
import { HowItWorks } from "@/components/earn/how-it-works";
import { MarketDataUnavailable } from "@/components/earn/market-data-unavailable";
import { PickCards } from "@/components/earn/pick-cards";
import { NoStakedHero, StakedHero } from "@/components/earn/staked-hero";
import { RemoteLogo } from "@/components/remote-logo";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getDiscoverData, type DiscoverData } from "@/lib/discover";
import { formatInteger } from "@/lib/math";

async function loadEarn(): Promise<DiscoverData | null> {
  await connection();
  try {
    return await getDiscoverData();
  } catch (error) {
    console.error("Earn data unavailable:", error);
    return null;
  }
}

function venueLogos(data: DiscoverData): Record<string, string> {
  return Object.fromEntries(data.venues.flatMap((v) => (v.logo ? [[v.id, v.logo]] : [])));
}

/** "Earn funding on 3 Solana venues:" with CoinGecko logos. Hidden without data. */
export async function VenueChips() {
  const data = await loadEarn();
  const live = data?.venues.filter((v) => v.live) ?? [];
  if (live.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
      <span>Earn funding on {formatInteger(live.length)} Solana venues:</span>
      {live.map((v) => (
        <span
          key={v.id}
          className="inline-flex items-center gap-1.5 rounded-md border bg-card py-[3px] pr-2.5 pl-1 text-foreground"
        >
          {v.logo && <RemoteLogo src={v.logo} size={20} />}
          {v.name}
        </span>
      ))}
    </div>
  );
}

export function VenueChipsSkeleton() {
  return (
    <div aria-hidden="true" className="mt-1 flex flex-wrap items-center gap-2">
      <Skeleton className="h-4 w-48" />
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-7 w-24" />
      ))}
    </div>
  );
}

function toCategoryTabs(data: DiscoverData): CategoryTab[] {
  return data.categories.map((c) => ({
    name: c.name,
    averageApr: c.averageApr,
    rows: c.top.map((m) => ({
      key: m.asset.key,
      symbol: m.asset.symbol,
      image: m.asset.image,
      venue: m.venue.name,
      apr: m.apr,
    })),
  }));
}

/** The best staked hedge; the market-data notice when CoinGecko fails (EarnMarket then shows only How it works). */
export async function EarnHero() {
  const data = await loadEarn();
  if (!data) return <MarketDataUnavailable />;
  return data.hero ? <StakedHero row={data.hero} /> : <NoStakedHero />;
}

export function EarnHeroSkeleton() {
  return (
    <div aria-busy="true" className="flex">
      <span className="sr-only" role="status">
        Loading the best staked hedge…
      </span>
      <Card aria-hidden="true" variant="featured" className="flex-1 gap-3 px-6">
        <Skeleton className="h-4 w-36" />
        <div className="flex items-center gap-3">
          <Skeleton className="size-10 rounded-full" />
          <Skeleton className="h-8 w-[min(520px,80%)]" />
        </div>
        <Skeleton className="h-5 w-72 max-w-full" />
        <Skeleton className="h-9 w-56 max-w-full" />
        <Skeleton className="h-4 w-full max-w-[640px]" />
        <Skeleton className="h-9 w-64 max-w-full" />
      </Card>
    </div>
  );
}

/** The other picks, categories, moves and the filled-in how-it-works figures. */
export async function EarnMarket() {
  const data = await loadEarn();
  if (!data) return <HowItWorks figures={null} venueLogos={{}} />;
  return (
    <>
      <PickCards
        spotPerp={data.spotPerp}
        spotPerpGrade={data.spotPerpGrade}
        spotRowsEmpty={data.spotRowsEmpty}
        perpPerp={data.perpPerp}
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-4">
        <section aria-labelledby="categories-title" className="flex">
          <Card className="flex-1">
            <CardHeader>
              <CardTitle render={<h2 id="categories-title" />}>Where funding is highest</CardTitle>
              <CardDescription>Yearly rate shorts are paid, by type of coin. Highest first.</CardDescription>
              <CoinGeckoCredit>Rates and categories via</CoinGeckoCredit>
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
              <CardDescription>Funding rates that changed the most in the last 24 hours.</CardDescription>
              <CoinGeckoCredit>Rates via</CoinGeckoCredit>
            </CardHeader>
            <CardContent>
              <Suspense fallback={<BiggestMovesSkeleton />}>
                <BiggestMovesList />
              </Suspense>
            </CardContent>
          </Card>
        </section>
      </div>
      <HowItWorks figures={data.how} venueLogos={venueLogos(data)} />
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

/** Same shape as EarnMarket while the data loads. */
export function EarnMarketSkeleton() {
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
