import { Check, Minus, TriangleAlert } from "lucide-react";

import { CHECK_STATE_WORD, type CheckLine, type CheckState } from "@/components/scanner/check-list";
import { Badge } from "@/components/ui/badge";

const VARIANT = { pass: "positive", warn: "warning", none: "secondary" } as const;
const ICON: Record<CheckState, typeof Check> = { pass: Check, warn: TriangleAlert, none: Minus };

/** The CoinGecko checks as small pass / warn / no-data pills, read out in full to screen readers. */
export function CheckPills({ lines, className }: { lines: CheckLine[]; className?: string }) {
  return (
    <div className={className}>
      <ul aria-label="CoinGecko checks" className="flex flex-wrap gap-1 max-sm:justify-start">
        {lines.map((l) => {
          const Icon = ICON[l.state];
          return (
            <li key={l.key}>
              <Badge variant={VARIANT[l.state]} title={`${l.label}: ${l.detail}`}>
                <Icon aria-hidden="true" strokeWidth={2.5} />
                <span aria-hidden="true">{l.short}</span>
                <span className="sr-only">
                  {l.label}: {CHECK_STATE_WORD[l.state]}. {l.detail}
                </span>
              </Badge>
            </li>
          );
        })}
      </ul>
      <span className="mt-1 block text-[11px] text-muted-foreground">via CoinGecko</span>
    </div>
  );
}
