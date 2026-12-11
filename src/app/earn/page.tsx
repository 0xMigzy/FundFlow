import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { EARN_COPY } from "@/components/scanner/copy";
import { ScannerLoading, ScannerUnavailable } from "@/components/scanner/scanner-fallback";
import { SpotScanner } from "@/components/scanner/spot-scanner";
import { getSpotRows, type SpotData } from "@/lib/market-data";

export const metadata: Metadata = { title: "Earn" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function EarnPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<ScannerLoading id="earn-title" copy={EARN_COPY} />}>
      <EarnResults searchParams={searchParams} />
    </Suspense>
  );
}

async function EarnResults({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  // `/earn?coin=SOL` opens Earn searched for that coin.
  const { coin } = await searchParams;
  const query = typeof coin === "string" ? coin.trim() : "";
  let data: SpotData;
  try {
    data = await getSpotRows();
  } catch (error) {
    console.error("Earn data unavailable:", error);
    return <ScannerUnavailable id="earn-title" copy={EARN_COPY} />;
  }
  // Keyed by the coin so following another `?coin=` link while on Earn resets the search.
  return <SpotScanner key={query} rows={data.rows} efficientRows={data.efficientRows} fetchedAt={data.fetchedAt} initialQuery={query} />;
}
