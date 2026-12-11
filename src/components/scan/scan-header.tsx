"use client";

import { CircleHelp } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

const STEPS = [
  "Long the venue with the lower funding rate.",
  "Short the venue with the higher funding rate.",
  "Capture the funding difference while reducing directional price exposure.",
] as const;

/** Scan's only heading, its description and the How it works dialog. */
export function ScanHeader() {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex max-w-[720px] flex-col gap-1.5">
        <h1 id="scan-title" className="text-[28px] leading-tight font-semibold tracking-tight max-sm:text-2xl">
          Scan
        </h1>
        <p className="text-pretty text-muted-foreground">
          Discover funding spreads across DEXs and CEXs. Long one venue and short another to capture the funding difference.
        </p>
      </div>
      <Dialog>
        <DialogTrigger className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11">
          <CircleHelp aria-hidden="true" className="size-4" />
          How it works
        </DialogTrigger>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>How Scan works</DialogTitle>
            <DialogDescription>Two perps on the same asset, one long and one short, on different venues.</DialogDescription>
          </DialogHeader>
          <ol className="flex flex-col gap-3 text-sm">
            {STEPS.map((step, i) => (
              <li key={step} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="inline-flex size-6 flex-none items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground"
                >
                  {i + 1}
                </span>
                <span className="pt-0.5 text-pretty">{step}</span>
              </li>
            ))}
          </ol>
          <p role="note" className="rounded-lg border bg-muted/40 p-3 text-sm text-pretty text-muted-foreground">
            Funding rates change. Trading fees, price basis between the venues, slippage and liquidation risks remain on both legs. Lower risk
            means fewer warning signs, never no risk.
          </p>
        </DialogContent>
      </Dialog>
    </header>
  );
}
