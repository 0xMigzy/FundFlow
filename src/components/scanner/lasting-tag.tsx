"use client";

import { cn } from "cn";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LASTING_LABEL, medianText, type HedgeChecks } from "@/lib/hedge-checks";

/** "Market-wide · likely to last" or "Phoenix only · may fade fast", with the median and venue count in a tooltip. */
export function LastingTag({ lasting, className }: { lasting: HedgeChecks["lasting"]; className?: string }) {
  if (!lasting) return null;
  const detail = `${medianText(lasting)} (via CoinGecko).`;
  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(
          // An invisible hit area brings the tag up to a 44px touch target.
          "relative cursor-help text-xs whitespace-nowrap underline decoration-dotted underline-offset-2 after:absolute after:-inset-y-3 after:inset-x-0",
          lasting.verdict === "phoenixOnly" ? "text-warning" : lasting.verdict === "marketWide" ? "text-positive" : "text-muted-foreground",
          className
        )}
      >
        {LASTING_LABEL[lasting.verdict]}
        <span className="sr-only">. {detail}</span>
      </TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  );
}
