"use client";

import { Info } from "lucide-react";

import { checksPassed } from "@/components/earn/figures";
import { CHECK_STATE_WORD, type CheckLine } from "@/components/scanner/check-list";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** An info icon with a tooltip, reachable by keyboard. */
export function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={label}
        className="relative inline-flex size-4 items-center justify-center rounded-full text-muted-foreground after:absolute after:-inset-3 pointer-coarse:after:-inset-3.5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <Info aria-hidden="true" className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent className="max-w-[280px] text-pretty">{children}</TooltipContent>
    </Tooltip>
  );
}

/** "4/4"; hover or focus lists each CoinGecko check with its result and figure. */
export function ChecksCell({ lines }: { lines: readonly CheckLine[] }) {
  return (
    <Tooltip>
      <TooltipTrigger className="relative cursor-help whitespace-nowrap tabular-nums underline decoration-muted-foreground decoration-dotted underline-offset-4 after:absolute after:-inset-x-1 after:-inset-y-3 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        {checksPassed(lines)}
        <span className="sr-only">
          {" "}checks passed
          . {lines.map((l) => `${l.label}: ${CHECK_STATE_WORD[l.state]}. ${l.detail}`).join(" ")}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[320px] flex-col items-start gap-1.5 text-pretty">
        <ul className="flex flex-col gap-1.5">
          {lines.map((l) => (
            <li key={l.key}>
              <span className="font-semibold">
                {l.label}: {CHECK_STATE_WORD[l.state]}.
              </span>{" "}
              {l.detail}
            </li>
          ))}
        </ul>
        <p>Checks run again live before you sign.</p>
      </TooltipContent>
    </Tooltip>
  );
}
