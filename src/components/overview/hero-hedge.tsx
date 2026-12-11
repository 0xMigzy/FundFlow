"use client";

import { useState } from "react";
import Link from "next/link";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import { HedgeDialog } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import { LastingTag } from "@/components/scanner/lasting-tag";
import { buttonVariants } from "@/components/ui/button";
import { formatInteger, formatPercent } from "@/lib/math";
import { EXAMPLE_HOLD_DAYS } from "@/lib/earn-view";
import { earnHref, overviewReturn } from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE, SPOT_PERP_SIZE_USD } from "@/lib/venues";

function HowItWorksLink() {
  return (
    <a href="#how-it-works" className={cn(buttonVariants({ variant: "outline" }), "max-sm:min-h-11")}>
      How it works
    </a>
  );
}

/** The hero's live line: Earn's best standard hedge at the 7-day example hold (EXAMPLE_HOLD_DAYS) and 1×, its will-it-last tag and grade, and Start earning. */
export function HeroHedge({ row }: { row: SpotRow }) {
  const activation = usePhoenixActivation();
  // `session` gives each opening a fresh quote.
  const [dialog, setDialog] = useState<{ session: number; open: boolean } | null>(null);
  const { returnOnCapital } = overviewReturn(row);
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg">
        <span>
          Earn{" "}
          <span className="font-mono font-semibold text-positive">{returnOnCapital === null ? "—" : `≈${formatPercent(returnOnCapital)}`}</span>{" "}
          on capital · {formatInteger(EXAMPLE_HOLD_DAYS)}-day hold
        </span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          · hedging
          <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
            <RemoteLogo src={row.asset.image} size={24} />
            {row.asset.symbol}
          </span>
          in one transaction
        </span>
      </p>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
        <span>Estimate: yearly return on capital after fees, at today&apos;s funding, with no leverage · via CoinGecko</span>
        <LastingTag lasting={row.checks.lasting} />
        <GradeBadge state={row} />
      </p>
      <div className="flex flex-wrap gap-2.5 max-sm:[&>*]:flex-1">
        {ONE_CLICK_READY ? (
          <HedgeButton
            symbol={row.asset.symbol}
            label="Start earning"
            activation={activation}
            disabled={false}
            onHedge={() => setDialog((d) => ({ session: (d?.session ?? 0) + 1, open: true }))}
          />
        ) : (
          <Link href={earnHref(row.asset.symbol)} className={cn(buttonVariants(), "max-sm:min-h-11")}>
            Start earning
          </Link>
        )}
        <HowItWorksLink />
      </div>
      {dialog && (
        <HedgeDialog
          key={dialog.session}
          row={row}
          amountUsd={SPOT_PERP_SIZE_USD}
          holdDays={EXAMPLE_HOLD_DAYS}
          leverage={DEFAULT_LEVERAGE}
          margin={row.margin}
          open={dialog.open}
          onOpenChange={(open) => setDialog((d) => (d ? { ...d, open } : d))}
        />
      )}
    </>
  );
}

/** No Phoenix market with a Jupiter token pays shorts right now. */
export function HeroEmpty() {
  return (
    <>
      <p className="text-pretty text-muted-foreground">
        No Phoenix market with a Jupiter token pays shorts right now. Rates change every hour; check back soon.
      </p>
      <div className="flex flex-wrap gap-2.5 max-sm:[&>*]:flex-1">
        <Link href="/earn" className={cn(buttonVariants({ variant: "outline" }), "max-sm:min-h-11")}>
          See all hedges
        </Link>
        <HowItWorksLink />
      </div>
    </>
  );
}
