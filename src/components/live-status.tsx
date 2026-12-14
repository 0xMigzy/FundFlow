"use client";

import { cn } from "cn";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatInteger } from "@/lib/math";

/** One data source behind a page and how fresh it is; `state` null until it's been fetched. */
export type LiveSource = { name: string; state: "live" | "delayed" | "stale" | "noData" | null; detail?: string };

const STATE_WORD: Record<NonNullable<LiveSource["state"]>, string> = { live: "Live", delayed: "Delayed", stale: "Stale", noData: "No data" };

/**
 * A page's data status: "Loading…" until every source has been fetched, then
 * a green "Live data" when every source is live, else an amber "N of M live"
 * whose popover (hover, focus or tap) lists each source with its state.
 */
export function LiveStatus({ sources }: { sources: readonly LiveSource[] }) {
  const loading = sources.length === 0 || sources.some((s) => s.state === null);
  const live = sources.filter((s) => s.state === "live").length;
  const allLive = !loading && live === sources.length;

  return (
    <span aria-live="polite" className="inline-flex items-center text-sm text-muted-foreground">
      {loading ? (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/50" />
          Loading…
        </span>
      ) : (
        <Popover>
          <PopoverTrigger
            openOnHover
            delay={150}
            className={cn(
              "-mx-1 inline-flex min-h-8 items-center gap-1.5 rounded-md px-1 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11",
              !allLive && "text-foreground"
            )}
          >
            <span aria-hidden="true" className={cn("size-2 flex-none rounded-full", allLive ? "bg-positive" : "bg-warning")} />
            <span className="tabular-nums">{allLive ? "Live data" : `${formatInteger(live)} of ${formatInteger(sources.length)} live`}</span>
            <span className="sr-only">: show each source&apos;s status</span>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
            <p className="font-medium">Data sources</p>
            <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain text-[13px]">
              {sources.map((s) => (
                <li key={s.name}>
                  <span className="font-medium">{s.name}</span>
                  <span className={s.state === "live" ? "text-muted-foreground" : "text-warning"}> · {STATE_WORD[s.state ?? "noData"]}</span>
                  {s.detail && <span className="block text-muted-foreground tabular-nums">{s.detail}</span>}
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}
    </span>
  );
}
