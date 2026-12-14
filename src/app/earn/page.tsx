import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { EarnSkeleton } from "@/components/earn/earn-header";
import { EarnView } from "@/components/earn/earn-view";
import type { EarnData } from "@/lib/earn-view";
import { HEDGE_SLIPPAGE_BPS } from "@/lib/hedge-tx";
import { getEarnData } from "@/lib/market-data";

export const metadata: Metadata = { title: "Earn" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function EarnPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<EarnSkeleton />}>
      <EarnResults searchParams={searchParams} />
    </Suspense>
  );
}

async function EarnResults({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  // `/earn?coin=SOL` opens Earn on that market (Scan's "Earn →" links).
  const { coin } = await searchParams;
  const query = typeof coin === "string" ? coin.trim() : "";
  let data: EarnData | null = null;
  try {
    data = await getEarnData();
  } catch (error) {
    // The page still renders; the client retries and shows the error state if that fails too.
    console.error("Earn data unavailable:", error);
  }
  // Keyed by the coin so following another `?coin=` link while on Earn loads that market.
  return <EarnView key={query} initial={data} initialCoin={query} slippageBps={HEDGE_SLIPPAGE_BPS} />;
}
