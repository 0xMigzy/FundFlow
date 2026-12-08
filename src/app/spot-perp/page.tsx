import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { SPOT_COPY } from "@/components/scanner/copy";
import { ScannerLoading, ScannerUnavailable, venueOptions, viewFrom } from "@/components/scanner/scanner-fallback";
import { SpotScanner } from "@/components/scanner/spot-scanner";
import { getSpotRows, type SpotData } from "@/lib/market-data";

export const metadata: Metadata = { title: "Spot + perp" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function SpotPerpPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<ScannerLoading id="spot-title" copy={SPOT_COPY} />}>
      <SpotPerpResults searchParams={searchParams} />
    </Suspense>
  );
}

async function SpotPerpResults({ searchParams }: Props) {
  const view = viewFrom(await searchParams);
  await connection();
  let data: SpotData;
  try {
    data = await getSpotRows();
  } catch (error) {
    console.error("Spot + perp data unavailable:", error);
    return <ScannerUnavailable id="spot-title" copy={SPOT_COPY} />;
  }
  return (
    <SpotScanner rows={data.rows} venues={venueOptions(data.logos)} fetchedAt={data.fetchedAt} initialView={view} />
  );
}
