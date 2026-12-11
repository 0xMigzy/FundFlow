import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { ScanHeader } from "@/components/scan/scan-header";
import { ScanView } from "@/components/scan/scan-view";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { getScanWire } from "@/lib/scan-data";
import type { ScanWire } from "@/lib/scan-routes";

export const metadata: Metadata = { title: "Scan" };

export default function ScanPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 max-sm:gap-5">
          <ScanHeader />
          <ScannerSkeleton />
        </div>
      }
    >
      <ScanResults />
    </Suspense>
  );
}

async function ScanResults() {
  await connection();
  let data: ScanWire | null = null;
  try {
    data = await getScanWire();
  } catch (error) {
    // The page still renders; the client retries and shows the error panel with Try again if that fails too.
    console.error("Scan data unavailable:", error instanceof Error ? error.message : error);
  }
  return <ScanView initial={data} />;
}
