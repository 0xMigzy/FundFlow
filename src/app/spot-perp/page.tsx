import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { SPOT_COPY } from "@/components/scanner/copy";
import { ScannerLoading, ScannerUnavailable } from "@/components/scanner/scanner-fallback";
import { SpotScanner } from "@/components/scanner/spot-scanner";
import { getSpotRows, type SpotData } from "@/lib/market-data";

export const metadata: Metadata = { title: "Spot + perp" };

export default function SpotPerpPage() {
  return (
    <Suspense fallback={<ScannerLoading id="spot-title" copy={SPOT_COPY} />}>
      <SpotPerpResults />
    </Suspense>
  );
}

async function SpotPerpResults() {
  await connection();
  let data: SpotData;
  try {
    data = await getSpotRows();
  } catch (error) {
    console.error("Spot + perp data unavailable:", error);
    return <ScannerUnavailable id="spot-title" copy={SPOT_COPY} />;
  }
  return <SpotScanner rows={data.rows} efficientRows={data.efficientRows} fetchedAt={data.fetchedAt} />;
}
