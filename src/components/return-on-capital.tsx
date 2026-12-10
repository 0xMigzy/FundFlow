import { cn } from "cn";

import { formatPercent } from "@/lib/math";

/** "Return on capital +2.9%": the small line shown next to every Net APR; nothing without a figure. */
export function ReturnOnCapital({ value, className }: { value: number | null; className?: string }) {
  if (value === null) return null;
  return (
    <span className={cn("block text-xs text-muted-foreground", className)}>
      Return on capital <span className="font-mono">{formatPercent(value, { signed: true })}</span>
    </span>
  );
}
