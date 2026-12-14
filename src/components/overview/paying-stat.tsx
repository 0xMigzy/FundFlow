"use client";

import { useEarnData } from "@/components/earn/use-earn-data";
import { Stat } from "@/components/overview/stat";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/components/use-polled-data";
import type { EarnData } from "@/lib/earn-view";
import { payingCount } from "@/lib/featured";
import { formatInteger } from "@/lib/math";

const LABEL = "markets paying after fees";
const NOTE = "Cash & carry markets with a positive est. net return after fees over the 7-day example";

/**
 * The hero's live count of Cash & carry markets paying after fees (Earn's
 * data, polled); "—" when the data didn't load or Phoenix's is stale, so
 * nothing is claimed. `renderedAt` is the server's clock, so the first paint
 * matches it.
 */
export function PayingStat({ initial, renderedAt }: { initial: EarnData | null; renderedAt: number }) {
  const earn = useEarnData(initial);
  const now = useNow(renderedAt);
  if (!earn.data) return earn.error ? <Unknown why="Market data isn’t available right now" /> : <PayingStatSkeleton />;
  const count = payingCount(earn.data, now, earn.settled);
  return count === null ? <Unknown why="Phoenix data is out of date" /> : <Stat value={formatInteger(count)} label={LABEL} note={NOTE} />;
}

function Unknown({ why }: { why: string }) {
  return (
    <Stat
      value={
        <>
          —<span className="sr-only"> ({why})</span>
        </>
      }
      label={LABEL}
      note={why}
    />
  );
}

/** The count's cell while the market data loads. */
export function PayingStatSkeleton() {
  return (
    <Stat
      value={
        <>
          <Skeleton aria-hidden="true" className="h-8 w-8 max-sm:h-7" />
          <span className="sr-only">Loading…</span>
        </>
      }
      label={LABEL}
      note={NOTE}
    />
  );
}
