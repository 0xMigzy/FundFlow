"use client";

import { cn } from "cn";

import { parseFundingHistory, useJson, type FundingHistory } from "@/components/earn/use-json";
import { RemoteLogo } from "@/components/remote-logo";
import { Skeleton } from "@/components/ui/skeleton";
import { formatInteger, formatPercent } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

const WIDTH = 600;
const HEIGHT = 160;
const GAP = 3;

/** Phoenix's daily funding for the market over 30 UTC days: one bar a day, nothing drawn for a day without data. */
export function FundingHistoryCard({ row }: { row: SpotRow }) {
  const history = useJson(`/api/funding-history?symbol=${encodeURIComponent(row.symbol)}`, parseFundingHistory);

  return (
    <section aria-labelledby="funding-history-title" className="rounded-lg border bg-card shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b px-5 py-3 max-sm:px-4">
        <h2 id="funding-history-title" className="font-semibold">
          Funding history
        </h2>
        <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <RemoteLogo src={row.asset.image} size={16} />
          {row.asset.symbol} perp
        </span>
      </div>
      <div className="flex min-h-[316px] flex-col gap-4 p-5 max-sm:p-4">
        {history.status === "ready" ? (
          <Loaded h={history.data} />
        ) : history.status === "error" ? (
          <p className="text-sm text-muted-foreground">Phoenix&apos;s funding history isn&apos;t available right now.</p>
        ) : (
          <div aria-hidden="true" className="flex flex-col gap-4">
            <Skeleton className="h-12 w-40" />
            <Skeleton className="h-[160px] w-full" />
            <Skeleton className="h-4 w-64" />
          </div>
        )}
      </div>
    </section>
  );
}

function Loaded({ h }: { h: FundingHistory }) {
  const values = h.days.flatMap((d) => (d.apr === null ? [] : [Math.abs(d.apr)]));
  const scale = Math.max(...values, 1e-9);
  const barWidth = WIDTH / h.days.length;
  const mid = HEIGHT / 2;

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[13px] text-muted-foreground">Average daily funding APR</p>
          <p className="text-3xl font-semibold tabular-nums">{h.averageApr === null ? "—" : formatPercent(h.averageApr)}</p>
        </div>
        <div className="text-right">
          <p className="text-[13px] text-muted-foreground">Positive days</p>
          <p className="font-medium tabular-nums">{h.positiveShare === null ? "—" : formatPercent(h.positiveShare, { decimals: 0 })}</p>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className="h-[160px] w-full"
      >
        <line x1={0} x2={WIDTH} y1={mid} y2={mid} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {h.days.map((d, i) => {
          if (d.apr === null) return null;
          const height = Math.max(1, (Math.abs(d.apr) / scale) * (mid - 4));
          return (
            <rect
              key={d.date}
              x={i * barWidth + GAP / 2}
              width={barWidth - GAP}
              y={d.apr >= 0 ? mid - height : mid}
              height={height}
              rx={1}
              className={cn(d.apr >= 0 ? "fill-positive" : "fill-destructive")}
            />
          );
        })}
      </svg>

      {/* sr-only on the wrapper: a table sizes to its content and escapes the clip. */}
      <div className="sr-only">
        <table>
          <caption>Daily funding APR, {h.from} to {h.to} UTC</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Funding APR</th>
            </tr>
          </thead>
          <tbody>
            {h.days.map((d) => (
              <tr key={d.date}>
                <td>{d.date}</td>
                <td>{d.apr === null ? "No data" : formatPercent(d.apr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-1 text-[13px] text-muted-foreground">
        <p className="tabular-nums">
          {formatInteger(h.daysWithData)}/{formatInteger(h.days.length)} days with data · {h.from} – {h.to} UTC
        </p>
        <p>Each bar is that day&apos;s hourly funding, annualised. Days without data are left blank.</p>
      </div>
    </>
  );
}
