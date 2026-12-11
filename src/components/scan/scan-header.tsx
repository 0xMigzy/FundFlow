import { DataSources } from "@/components/data-sources";

/** Scan's heading, its one-line description and the data sources. */
export function ScanHeader() {
  return (
    <header className="flex flex-col gap-1">
      <h1 id="scan-title" className="text-2xl font-semibold tracking-tight">
        Scan
      </h1>
      <p className="text-pretty text-muted-foreground">
        Funding spreads between perp venues: long the venue that pays less, short the one that pays more.
      </p>
      <DataSources />
    </header>
  );
}
