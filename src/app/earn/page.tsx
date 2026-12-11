import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { EarnHeader } from "@/components/earn/earn-header";
import { EarnView } from "@/components/earn/earn-view";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { SolanaLogo } from "@/components/site-footer";
import type { EarnData } from "@/lib/earn-view";
import { getEarnData } from "@/lib/market-data";

export const metadata: Metadata = { title: "Earn" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function EarnPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-6 max-sm:gap-5">
          <EarnHeader />
          <ScannerSkeleton />
        </div>
      }
    >
      <EarnResults searchParams={searchParams} />
    </Suspense>
  );
}

async function EarnResults({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  // `/earn?coin=SOL` opens Earn searched for that coin.
  const { coin } = await searchParams;
  const query = typeof coin === "string" ? coin.trim() : "";
  let data: EarnData | null = null;
  try {
    data = await getEarnData();
  } catch (error) {
    // The page still renders; the client retries and shows the error state if that fails too.
    console.error("Earn data unavailable:", error);
  }
  const solanaLogo = (
    <Suspense>
      <SolanaLogo />
    </Suspense>
  );
  // Keyed by the coin so following another `?coin=` link while on Earn resets the search.
  return <EarnView key={query} initial={data} initialQuery={query} solanaLogo={solanaLogo} />;
}
