import { cn } from "cn";

import type { Benchmark } from "@/lib/benchmark";
import { formatInteger, formatPercent, formatPoints } from "@/lib/math";

/** "Market median 18.2% APR across 12 venues · CoinGecko". */
export function benchmarkText(b: Benchmark): string {
  return `Market median ${formatPercent(b.medianApr)} APR across ${formatInteger(b.venues)} venues · CoinGecko`;
}

/** "Phoenix 12 points above", "Phoenix 3 points below" or "Phoenix in line with it". */
export function gapText(gapPoints: number): string {
  if (Math.round(Math.abs(gapPoints)) === 0) return "Phoenix in line with it";
  return `Phoenix ${formatPoints(gapPoints)} ${gapPoints > 0 ? "above" : "below"}`;
}

/** The market median and Phoenix's gap to it, as two short lines; nothing when there's no median. */
export function BenchmarkNote({
  benchmark,
  gapPoints,
  className,
}: {
  benchmark: Benchmark | null;
  /** Phoenix's APR minus the median, in percentage points (aprDifferencePoints). */
  gapPoints: number | null;
  className?: string;
}) {
  if (!benchmark) return null;
  return (
    <span className={cn("block text-xs text-pretty text-muted-foreground", className)}>
      {benchmarkText(benchmark)}
      {gapPoints !== null && (
        <>
          <br />
          <span className={cn(Math.round(gapPoints) > 0 && "text-positive")}>{gapText(gapPoints)}</span>
        </>
      )}
    </span>
  );
}
