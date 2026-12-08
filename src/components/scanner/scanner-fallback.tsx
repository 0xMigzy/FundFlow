import { MarketDataUnavailable } from "@/components/discover/market-data-unavailable";
import { ScannerSkeleton } from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import type { VenueOption } from "@/components/scanner/parts";
import { SOLANA_VENUES } from "@/lib/venues";

type Copy = { title: string; simpleText: string; proText: string; tight?: boolean };

/** Heading and shimmering rows while CoinGecko answers. */
export function ScannerLoading({ id, copy }: { id: string; copy: Copy }) {
  return (
    <>
      <ScannerHeading id={id} title={copy.title} view={null} simpleText={copy.simpleText} proText={copy.proText} tight={copy.tight} />
      <ScannerSkeleton />
    </>
  );
}

export function ScannerUnavailable({ id, copy }: { id: string; copy: Copy }) {
  return (
    <>
      <ScannerHeading id={id} title={copy.title} view={null} simpleText={copy.simpleText} proText={copy.proText} tight={copy.tight} />
      <MarketDataUnavailable />
    </>
  );
}

/** ?view=pro → "pro"; anything else is the Simple view. */
export function viewFrom(searchParams: Record<string, string | string[] | undefined>) {
  return searchParams.view === "pro" ? ("pro" as const) : ("simple" as const);
}

export function venueOptions(logos: Record<string, string>): VenueOption[] {
  return SOLANA_VENUES.map((v) => ({ id: v.id, name: v.name, logo: logos[v.id] ?? null }));
}
