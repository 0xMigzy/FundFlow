import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { DataStatus } from "@/components/data-status";
import { MarketDataUnavailable } from "@/components/overview/market-data-unavailable";
import { PageHeading } from "@/components/page-heading";
import { FundingCategories, FundingCategoriesSkeleton } from "@/components/scan/funding-categories";
import { ScanTable } from "@/components/scan/scan-table";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { getScanData, type ScanData } from "@/lib/scan-data";

export const metadata: Metadata = { title: "Scan" };

export default function ScanPage() {
  return (
    <section aria-labelledby="scan-title" className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <DataStatus />
        <PageHeading id="scan-title">Scan</PageHeading>
        <p className="max-w-[880px] text-pretty text-muted-foreground">
          Every Phoenix perp: what it pays shorts, how deep it is, and whether Earn can hedge it.
        </p>
      </div>
      <Suspense fallback={<ScannerSkeleton />}>
        <ScanResults />
      </Suspense>
      <Suspense fallback={<FundingCategoriesSkeleton />}>
        <FundingCategories />
      </Suspense>
    </section>
  );
}

async function ScanResults() {
  await connection();
  let data: ScanData;
  try {
    data = await getScanData();
  } catch (error) {
    console.error("Scan data unavailable:", error instanceof Error ? error.message : error);
    return <MarketDataUnavailable />;
  }
  return <ScanTable rows={data.rows} fetchedAt={data.fetchedAt} />;
}
