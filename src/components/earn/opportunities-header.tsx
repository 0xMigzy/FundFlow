"use client";

import { CircleCheck, Clock, RefreshCw, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { useNow } from "@/components/earn/use-earn-data";
import { freshnessBySource, type EarnData, type Freshness, type FreshnessSource } from "@/lib/earn-view";
import { formatAge, formatInteger, secondsSince } from "@/lib/math";

const SOURCES: { key: FreshnessSource; label: string }[] = [
  { key: "market", label: "Funding & prices" },
  { key: "quotes", label: "Jupiter quotes" },
  { key: "history", label: "Funding history" },
  { key: "staking", label: "Staking" },
];

const WORD: Record<Freshness, string> = { live: "Live", delayed: "Delayed", stale: "Stale" };
const ICON = { live: CircleCheck, delayed: Clock, stale: TriangleAlert } as const;
const TONE: Record<Freshness, string> = { live: "text-positive", delayed: "text-warning", stale: "text-destructive" };

/** "Hedge opportunities", the count, the hold assumption, per-source freshness and the refresh button. */
export function OpportunitiesHeader({
  count,
  holdDays,
  data,
  refreshing,
  onRefresh,
}: {
  count: number;
  holdDays: number;
  data: EarnData;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const now = useNow(data.fetchedAt);
  const fresh = freshnessBySource(data.freshness, now);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex items-baseline gap-2">
        <h2 id="opportunities-title" className="text-lg font-semibold">
          Hedge opportunities
        </h2>
        <span role="status" className="text-sm text-muted-foreground tabular-nums">
          {formatInteger(count)} {count === 1 ? "market" : "markets"} · {formatInteger(holdDays)}-day hold assumption
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground md:ml-auto">
        <ul aria-label="Data freshness" className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {SOURCES.map(({ key, label }) => {
            const f = fresh[key];
            const at = data.freshness[key];
            const Icon = f ? ICON[f] : TriangleAlert;
            return (
              <li
                key={key}
                className="inline-flex items-center gap-1"
                title={at === null ? `${label}: unavailable` : `${label}: updated ${formatAge(secondsSince(at, now))} ago`}
              >
                <Icon aria-hidden="true" className={cn("size-3.5", f ? TONE[f] : "text-muted-foreground")} />
                <span>
                  {label}: <span className="font-medium text-foreground">{f ? WORD[f] : "Unavailable"}</span>
                </span>
              </li>
            );
          })}
        </ul>
        <span>
          Updated{" "}
          <time dateTime={new Date(data.fetchedAt).toISOString()} suppressHydrationWarning className="tabular-nums">
            {new Date(data.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </time>
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={refreshing ? "Refreshing rates" : "Refresh rates"}
          className="inline-flex size-9 items-center justify-center rounded-lg border border-input bg-card text-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 max-sm:size-11"
        >
          <RefreshCw aria-hidden="true" className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")} />
        </button>
      </div>
    </div>
  );
}
