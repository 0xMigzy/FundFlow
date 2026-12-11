import { DataSources } from "@/components/data-sources";
import { PageHeading } from "@/components/page-heading";

/** Earn's heading, its one-line description and the data sources. */
export function EarnHeader() {
  return (
    <header className="flex flex-col gap-1.5">
      <PageHeading id="earn-title">Earn</PageHeading>
      <p className="text-pretty text-muted-foreground">
        Buy a coin on Jupiter and short it on Phoenix in one transaction: price moves cancel out and the short earns funding every hour.
      </p>
      <DataSources />
    </header>
  );
}
