import { ScannerSkeleton } from "@/components/scanner/parts";
import { PageHeader } from "@/components/page-header";

/** Perp to perp's data line: funding from each venue's own API, the rest via CoinGecko. */
export const PERP_SOURCES = "CoinGecko · venue APIs";

/** Scan's page header: title, one-line description and the active tab's data sources (Cash & carry's by default); each tab shows its own data status. */
export function ScanHeader({ sources }: { sources?: string }) {
  return <PageHeader title="Scan" subtitle="Compare funding rates and find markets worth hedging" sources={sources} />;
}

/** Scan while its data loads: the header, the tabs' footprint and skeleton rows. */
export function ScanSkeleton() {
  return (
    <>
      <ScanHeader />
      <div aria-hidden="true" className="h-[52px] w-[300px] rounded-md bg-muted max-sm:w-full" />
      <ScannerSkeleton />
    </>
  );
}
