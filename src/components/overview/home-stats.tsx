import { venueState } from "@/components/scan/figures";
import { formatAge, formatInteger, secondsSince } from "@/lib/math";
import { EXAMPLE_HOLD_DAYS } from "@/lib/earn-view";
import type { OverviewData } from "@/lib/overview";

function Stat({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  return (
    <div title={title} className="flex flex-col gap-0.5">
      <dt className="order-2 text-xs text-muted-foreground">{label}</dt>
      <dd className="order-1 text-xl font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

/** Live counts: markets read, hedges that pay, venues with fresh data and how old Earn's data is, at `nowMs`. */
export function HomeStats({ data, nowMs }: { data: OverviewData; nowMs: number }) {
  const live = data.venues?.filter((v) => venueState(v, nowMs) === "live").length ?? null;
  return (
    <dl className="grid grid-cols-4 gap-4 max-sm:grid-cols-2">
      {data.marketsTracked !== null && (
        <Stat label="Markets tracked" title="Perp markets FundFlow reads funding from, across every venue on Scan.">
          {formatInteger(data.marketsTracked)}
        </Stat>
      )}
      <Stat
        label="Markets to earn on"
        title={`Phoenix markets with a Jupiter token whose funding pays shorts now, all listed below and on Earn. Returns are after fees over a ${formatInteger(EXAMPLE_HOLD_DAYS)}-day example hold at 1×, and can be negative.`}
      >
        {formatInteger(data.table.length)}
      </Stat>
      {data.venues !== null && live !== null && (
        <Stat label="Venues live" title="Venues whose rates were read on schedule; Scan lists why the others aren't live.">
          {formatInteger(live)} of {formatInteger(data.venues.length)}
        </Stat>
      )}
      <Stat label="Updated">{formatAge(secondsSince(data.fetchedAt, nowMs))} ago</Stat>
    </dl>
  );
}
