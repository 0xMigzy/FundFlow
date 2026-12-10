import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";

import { PAIR_COPY } from "@/components/scanner/copy";
import { PairScanner } from "@/components/scanner/pair-scanner";
import { ScannerLoading, ScannerUnavailable } from "@/components/scanner/scanner-fallback";
import { getPairData } from "@/lib/market-data";
import type { PairData } from "@/lib/pair-data";

export const metadata: Metadata = { title: "Perp + perp" };

export default function PerpPerpPage() {
  return (
    <Suspense
      fallback={
        <section aria-labelledby="pair-title" className="flex flex-col gap-4">
          <ScannerLoading id="pair-title" copy={PAIR_COPY} />
        </section>
      }
    >
      <PerpPerpResults />
    </Suspense>
  );
}

async function PerpPerpResults() {
  await connection();
  let data: PairData;
  try {
    data = await getPairData();
  } catch (error) {
    console.error("Perp + perp data unavailable:", error);
    return (
      <section aria-labelledby="pair-title" className="flex flex-col gap-4">
        <ScannerUnavailable id="pair-title" copy={PAIR_COPY} />
      </section>
    );
  }
  return <PairScanner data={data} />;
}
