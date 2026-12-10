"use client";

import { useState } from "react";
import Link from "next/link";
import { cn } from "cn";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { GradeBadge } from "@/components/grade-badge";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import { HedgeDialog } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import { LastingTag } from "@/components/scanner/lasting-tag";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatPercent, formatUsd, startingHedgeSizeUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { SPOT_PERP_SIZE_USD } from "@/lib/venues";

const LABEL = "Best Staked hedge";

function HedgesLink({ children }: { children: React.ReactNode }) {
  return (
    <Link href="/hedges" className={cn(buttonVariants({ variant: "outline" }), "max-sm:h-11")}>
      <span>
        {children} <span aria-hidden="true">→</span>
      </span>
    </Link>
  );
}

/** Earn's first card: the best staked hedge, with one button to open it. */
export function StakedHero({ row }: { row: SpotRow }) {
  const activation = usePhoenixActivation();
  // `session` gives each opening a fresh quote.
  const [dialog, setDialog] = useState<{ session: number; open: boolean } | null>(null);
  const roc = row.returnOnCapital ?? 0;
  const minimumUsd = row.recommendedMinimumUsd;
  const buildable = row.marginOption?.buildable ?? false;

  return (
    <section aria-labelledby="hero-title" className="flex">
      <Card variant="featured" className="flex-1 gap-3 px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-muted-foreground">{LABEL}</span>
          <div className="flex items-center gap-3">
            <LastingTag lasting={row.checks.lasting} />
            <GradeBadge state={row} tone="positive" />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <RemoteLogo src={row.asset.image} size={40} />
          <h2 id="hero-title" className="text-2xl font-semibold text-balance">
            Earn ≈{formatPercent(roc)} on {row.asset.symbol} without betting on price
          </h2>
        </div>
        <p className="text-pretty text-muted-foreground">Staking + funding · {row.margin} margin · one transaction</p>
        <div>
          <p>
            <span className={cn("font-mono text-[28px] font-semibold", roc < 0 ? "text-destructive" : "text-positive")}>
              {formatPercent(roc, { signed: true })}
            </span>{" "}
            <span className="text-[13px] text-muted-foreground">return on capital, yearly after fees</span>
          </p>
          <p className="text-[13px] text-pretty text-muted-foreground">
            Funding <span className="font-mono">{formatPercent(row.apr, { signed: true })}</span>
            {row.stakingYield !== null && (
              <>
                {" "}
                · staking <span className="font-mono">{formatPercent(row.stakingYield, { signed: true })}</span>
              </>
            )}{" "}
            · net APR <span className="font-mono">{formatPercent(row.netApr, { signed: true })}</span> · ties up{" "}
            <span className="font-mono">{formatUsd(row.capitalPer1000Usd)}</span> per $1,000 hedged
          </p>
        </div>
        {minimumUsd !== null && (
          <p className="text-sm">
            Recommended minimum: <b className="font-mono font-semibold">{formatUsd(minimumUsd)}</b>
          </p>
        )}
        <CoinGeckoCredit>Funding, staking and checks via</CoinGeckoCredit>
        <div className="mt-1 flex flex-wrap items-center gap-3 max-sm:[&>*]:flex-1">
          {!buildable ? (
            <span className="text-sm text-muted-foreground max-sm:basis-full">Opens after mainnet test</span>
          ) : (
            ONE_CLICK_READY && (
              <HedgeButton
                symbol={row.asset.symbol}
                label="Start earning"
                activation={activation}
                disabled={false}
                onHedge={() => setDialog((d) => ({ session: (d?.session ?? 0) + 1, open: true }))}
              />
            )
          )}
          <HedgesLink>See all hedges</HedgesLink>
        </div>
      </Card>
      {dialog && (
        <HedgeDialog
          key={dialog.session}
          row={row}
          amountUsd={startingHedgeSizeUsd(minimumUsd, SPOT_PERP_SIZE_USD)}
          margin={row.margin}
          open={dialog.open}
          onOpenChange={(open) => setDialog((d) => (d ? { ...d, open } : d))}
        />
      )}
    </section>
  );
}

/** The hero when no staked hedge pays after fees. */
export function NoStakedHero() {
  return (
    <section aria-labelledby="hero-title" className="flex">
      <Card variant="featured" className="flex-1 gap-3 px-6">
        <span className="text-[13px] font-semibold text-muted-foreground">{LABEL}</span>
        <h2 id="hero-title" className="text-2xl font-semibold text-balance">
          Earn on SOL without betting on price
        </h2>
        <p className="text-pretty text-muted-foreground">
          No hedge with a staked SOL token as margin pays after fees right now. Rates update every few minutes.
        </p>
        <div className="mt-1 flex max-sm:[&>*]:flex-1">
          <HedgesLink>See all hedges</HedgesLink>
        </div>
      </Card>
    </section>
  );
}
