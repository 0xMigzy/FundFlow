import { MarketDataUnavailable } from "@/components/discover/market-data-unavailable";
import type { ScannerCopy } from "@/components/scanner/copy";
import { ScannerSkeleton, type VenueOption } from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import { SOLANA_VENUES } from "@/lib/venues";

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

export function venueOptions(logos: Record<string, string>): VenueOption[] {
  return SOLANA_VENUES.map((v) => ({ id: v.id, name: v.name, logo: logos[v.id] ?? null }));
}
