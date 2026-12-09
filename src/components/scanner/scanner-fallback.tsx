import { MarketDataUnavailable } from "@/components/discover/market-data-unavailable";
import type { ScannerCopy } from "@/components/scanner/copy";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";

/** Heading and shimmering rows while CoinGecko answers. */
export function ScannerLoading({ id, copy }: { id: string; copy: ScannerCopy }) {
  return (
    <>
      <ScannerHeading id={id} copy={copy} />
      <ScannerSkeleton />
    </>
  );
}

export function ScannerUnavailable({ id, copy }: { id: string; copy: ScannerCopy }) {
  return (
    <>
      <ScannerHeading id={id} copy={copy} />
      <MarketDataUnavailable />
    </>
  );
}
