"use client";

import { cn } from "cn";

import { DataSources } from "@/components/data-sources";
import { PageHeading } from "@/components/page-heading";
import { useNow } from "@/components/use-polled-data";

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

/**
 * "{label} · ● Live data" while the page's data is younger than
 * `staleAfterMs`, "● Delayed since HH:MM" once it isn't; re-checked every few
 * seconds. With no data yet it says so.
 */
export function DataStatus({ fetchedAt, staleAfterMs, label }: { fetchedAt: number | null; staleAfterMs: number; label?: string }) {
  const now = useNow(fetchedAt ?? 0);
  const delayed = fetchedAt !== null && now - fetchedAt > staleAfterMs;

  return (
    <p aria-live="polite" className="inline-flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
      {label && (
        <>
          <span>{label}</span>
          <span aria-hidden="true">·</span>
        </>
      )}
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 rounded-full",
            fetchedAt === null ? "bg-muted-foreground/50" : delayed ? "bg-warning" : "bg-positive"
          )}
        />
        {fetchedAt === null ? (
          "Waiting for data"
        ) : delayed ? (
          <span className="text-foreground">
            Delayed since{" "}
            <time dateTime={new Date(fetchedAt).toISOString()} suppressHydrationWarning className="tabular-nums">
              {new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </time>
          </span>
        ) : (
          "Live data"
        )}
      </span>
    </p>
  );
}
