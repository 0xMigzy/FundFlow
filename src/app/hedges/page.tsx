import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { HEDGES_COPY } from "@/components/scanner/copy";
import { ScannerLoading, ScannerUnavailable } from "@/components/scanner/scanner-fallback";
import { SpotScanner } from "@/components/scanner/spot-scanner";
import { getSpotRows, type SpotData } from "@/lib/market-data";

export const metadata: Metadata = { title: "Hedges" };

export default function HedgesPage() {
  return (
    <Suspense fallback={<ScannerLoading id="hedges-title" copy={HEDGES_COPY} />}>
      <HedgesResults />
    </Suspense>
  );
}

async function HedgesResults() {
  await connection();
  let data: SpotData;
  try {
    data = await getSpotRows();
  } catch (error) {
    console.error("Hedges data unavailable:", error);
    return <ScannerUnavailable id="hedges-title" copy={HEDGES_COPY} />;
  }
  return <SpotScanner rows={data.rows} efficientRows={data.efficientRows} fetchedAt={data.fetchedAt} />;
}
