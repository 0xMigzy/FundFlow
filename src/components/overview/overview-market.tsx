import { connection } from "next/server";

import { BestHedge, HedgeBox, NoHedge } from "@/components/overview/best-hedge";
import { HomeStats } from "@/components/overview/home-stats";
import { HomeTable } from "@/components/overview/home-table";
import { HowItWorks } from "@/components/overview/how-it-works";
import { MarketDataUnavailable } from "@/components/overview/market-data-unavailable";
import { Skeleton } from "@/components/ui/skeleton";
import { getOverviewData, type OverviewData } from "@/lib/overview";

/** Home's figures and the time they're shown at; null data when the market data fails. */
async function loadOverview(): Promise<{ data: OverviewData | null; nowMs: number }> {
  await connection();
  const nowMs = Date.now();
  try {
    return { data: await getOverviewData(), nowMs };
  } catch (error) {
    console.error("Market data unavailable:", error);
    return { data: null, nowMs };
  }
}

/** The best-hedge box, the live stats, the table of hedges that pay and How it works. */
export async function OverviewMarket() {
  const { data, nowMs } = await loadOverview();
  if (!data) {
    return (
      <>
        <HedgeBox>
          <MarketDataUnavailable />
        </HedgeBox>
        <HowItWorks best={null} />
      </>
    );
  }
  return (
    <>
      {data.best ? <BestHedge best={data.best} /> : <NoHedge highRiskOnly={data.table.some((r) => r.returnOnCapital > 0)} />}
      <HomeStats data={data} nowMs={nowMs} />
      {data.table.length > 0 && <HomeTable rows={data.table} />}
      <HowItWorks best={data.best} />
    </>
  );
}

export function OverviewMarketSkeleton() {
  return (
    <div aria-busy="true" className="contents">
      <span className="sr-only" role="status">
        Loading the best hedge…
      </span>
      <div aria-hidden="true" className="flex flex-col gap-4 rounded-md border p-5 max-sm:p-4">
        <Skeleton className="h-6 w-full max-w-xl" />
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-10 w-32" />
      </div>
      <div aria-hidden="true" className="grid grid-cols-4 gap-4 max-sm:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-12" />
        ))}
      </div>
      <div aria-hidden="true" className="flex flex-col gap-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-10" />
        ))}
      </div>
      <HowItWorks best={null} />
    </div>
  );
}
