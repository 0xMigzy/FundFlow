"use client";

import { CircleHelp } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { EARN_COPY } from "@/components/scanner/copy";

const SECTIONS = [
  {
    title: "The strategy",
    text: "You buy a coin on Jupiter and short the same amount on Phoenix, in one transaction. A price move gains on one leg what it loses on the other, so the position is price-neutral while the short collects funding every hour.",
  },
  {
    title: "Collateral",
    text: "Standard hedge: the coin stays in your wallet and USDC backs the short, about $2,000 per $1,000 hedged at 1×. Efficient hedge: the coin you buy backs the short. Phoenix counts it at a haircut set per token, so you add the difference in USDC; the cards above show the capital at your size.",
  },
  {
    title: "Funding payments",
    text: "When funding is positive, shorts are paid every hour. Rates change hourly and can turn negative, when the short pays instead. Returns shown are annualised on the capital tied up, after fees, over an assumed hold: 7 days for Standard, 30 for Efficient. You can close any time.",
  },
  {
    title: "Risks",
    text: "Price-neutral isn't risk-free. Funding can flip, the short can be liquidated if the price rises sharply and margin runs out, a margin token can lose its peg, thin liquidity makes exits costly, and venues, tokens or smart contracts can fail. Low risk means fewer warning signs, not no risk.",
  },
] as const;

/** Earn's only heading, its description and the How it works dialog. */
export function EarnHeader() {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex max-w-[720px] flex-col gap-1.5">
        <h1 id="earn-title" className="text-[28px] leading-tight font-semibold tracking-tight max-sm:text-2xl">
          {EARN_COPY.title}
        </h1>
        <p className="text-pretty text-muted-foreground">{EARN_COPY.text}</p>
      </div>
      <Dialog>
        <DialogTrigger className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:min-h-11">
          <CircleHelp aria-hidden="true" className="size-4" />
          How it works
        </DialogTrigger>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>How Earn works</DialogTitle>
            <DialogDescription>A hedge that earns funding without betting on price.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 text-sm">
            {SECTIONS.map((s) => (
              <section key={s.title} className="flex flex-col gap-1">
                <h2 className="font-semibold">{s.title}</h2>
                <p className="text-pretty text-muted-foreground">{s.text}</p>
              </section>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </header>
  );
}
