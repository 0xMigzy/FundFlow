"use client";

import { DataSources } from "@/components/data-sources";
import { PageHeading } from "@/components/page-heading";

/**
 * Every page's heading: big title and one grey line on the left, then the
 * data-sources line; the page's data status on the right (under it on phones).
 */
export function PageHeader({ title, subtitle, status, sources }: { title: string; subtitle: string; status?: React.ReactNode; sources?: string }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="flex min-w-0 flex-col gap-1">
        <PageHeading>{title}</PageHeading>
        <p className="text-pretty text-muted-foreground">{subtitle}</p>
        <DataSources className="text-[13px] text-muted-foreground" sources={sources} />
      </div>
      {status && <div className="text-sm text-muted-foreground sm:pt-2 sm:text-right">{status}</div>}
    </div>
  );
}
