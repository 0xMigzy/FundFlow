import { PageHeader } from "@/components/page-header";

/** Scan's page header: title, one-line description and, once data is in, the live status. */
export function ScanHeader({ status }: { status?: React.ReactNode }) {
  return <PageHeader title="Scan" subtitle="Perp-to-perp funding spreads across venues: long where funding is low, short where it's high." status={status} />;
}
