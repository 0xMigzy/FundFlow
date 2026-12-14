import { ScannerSkeleton } from "@/components/scanner/parts";
import { PageHeader } from "@/components/page-header";

/** Scan's page header: title and one-line description; each tab shows its own data status. */
export function ScanHeader() {
  return <PageHeader title="Scan" subtitle="Discover funding opportunities across perpetual markets and find your next hedge." />;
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
