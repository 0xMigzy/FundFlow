import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { PageView } from "@/components/page-view";
import { parseScanTab } from "@/components/scan/figures";
import { ScanSkeleton } from "@/components/scan/scan-header";
import { ScanView } from "@/components/scan/scan-view";
import type { EarnData } from "@/lib/earn-view";
import { getEarnData } from "@/lib/market-data";
import { getScanWire } from "@/lib/scan-data";
import type { ScanWire } from "@/lib/scan-routes";

export const metadata: Metadata = { title: "Scan" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function ScanPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <PageView>
      <Suspense fallback={<ScanSkeleton />}>
        <ScanResults searchParams={searchParams} />
      </Suspense>
    </PageView>
  );
}

/** Logs a source that failed and lets the page render without it: the client retries and shows Try again if that fails too. */
function unavailable(label: string) {
  return (error: unknown) => {
    console.error(`${label} unavailable:`, error instanceof Error ? error.message : error);
    return null;
  };
}

async function ScanResults({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  // `/scan?tab=carry` or `/scan?tab=perp` opens that tab (Overview's links); `&route=<marketKey>` opens that market's routes.
  const { tab, route } = await searchParams;
  const initialTab = parseScanTab(tab);
  const initialRoute = typeof route === "string" && route !== "" ? route : null;
  const [scan, earn] = await Promise.all([
    getScanWire().catch(unavailable("Scan data")) as Promise<ScanWire | null>,
    getEarnData().catch(unavailable("Cash & carry data")) as Promise<EarnData | null>,
  ]);
  // Keyed by the tab and route so following another `?tab=` or `?route=` link while on Scan opens it.
  return <ScanView key={`${initialTab ?? ""}|${initialRoute ?? ""}`} initialScan={scan} initialEarn={earn} initialTab={initialTab} initialRoute={initialRoute} />;
}
