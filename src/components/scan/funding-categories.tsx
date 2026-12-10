import { connection } from "next/server";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { CategoryTabs, type CategoryTab } from "@/components/scan/category-tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getFundingCategoryData } from "@/lib/overview";
import type { CategorySummary } from "@/lib/overview-model";

async function loadCategories(): Promise<CategorySummary[] | null> {
  await connection();
  try {
    return await getFundingCategoryData();
  } catch (error) {
    console.error("Market data unavailable:", error);
    return null;
  }
}

function toCategoryTabs(categories: CategorySummary[]): CategoryTab[] {
  return categories.map((c) => ({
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

function CategoriesCard({ children }: { children: React.ReactNode }) {
  return (
    <section aria-labelledby="categories-title" className="flex">
      <Card className="flex-1">
        <CardHeader>
          <CardTitle render={<h2 id="categories-title" />}>Where funding is highest</CardTitle>
          <CardDescription>Yearly rate shorts are paid, by type of coin. Highest first.</CardDescription>
          <CoinGeckoCredit>Rates and categories via</CoinGeckoCredit>
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

/** "Where funding is highest": funding by CoinGecko category; a short notice in the card when CoinGecko fails. */
export async function FundingCategories() {
  const categories = await loadCategories();
  return (
    <CategoriesCard>
      {categories ? (
        <CategoryTabs categories={toCategoryTabs(categories)} />
      ) : (
        <p className="text-[13px] text-muted-foreground">Funding by type of coin is unavailable right now: FundFlow couldn&apos;t reach CoinGecko.</p>
      )}
    </CategoriesCard>
  );
}

export function FundingCategoriesSkeleton() {
  return (
    <CategoriesCard>
      <div aria-busy="true" className="flex flex-col gap-3">
        <span className="sr-only" role="status">
          Loading funding rates…
        </span>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} aria-hidden="true" className="flex items-center gap-2.5">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-4 flex-1" />
          </div>
        ))}
      </div>
    </CategoriesCard>
  );
}
