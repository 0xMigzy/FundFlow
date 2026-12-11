"use client";

import { Activity, Layers } from "lucide-react";
import { cn } from "cn";

import { cardFigures } from "@/components/earn/figures";
import { RemoteLogo } from "@/components/remote-logo";
import { Skeleton } from "@/components/ui/skeleton";
import { fundingBasisLabel } from "@/lib/earn-view";
import { formatCompactUsd, formatInteger, formatPercent, formatUsdFine, fundingAprFromHourlyRate } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

const CARD = "rounded-lg border bg-card";

/** The selected market: what you'd hold, its yield before fees at the ticket's amount and leverage, and where it comes from. */
export function MarketCard({
  row,
  amountUsd,
  leverage,
  picks,
  onPick,
}: {
  row: SpotRow;
  amountUsd: number;
  leverage: number;
  /** The scanner's top markets. */
  picks: readonly SpotRow[];
  onPick: (row: SpotRow) => void;
}) {
  const symbol = row.asset.symbol;
  const f = cardFigures(row, amountUsd, leverage);
  const lasting = row.checks.lasting;
  const basis = row.checks.basis;
  const footnote =
    row.avgDays === null
      ? "Before fees. Phoenix has no funding history for this market yet, so this uses the current rate; it changes every hour and can turn negative."
      : `Before fees. Funding is the ${fundingBasisLabel(row)} average of hourly payments; it changes every hour and can turn negative.`;

  return (
    <section aria-labelledby="market-card-title" className={CARD}>
      <div className="flex flex-col gap-4 p-5 max-sm:p-4">
        <p className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
          <Layers aria-hidden="true" className="size-3.5" />
          Spot + perp
        </p>
        <h2 id="market-card-title" className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <Leg label="Long spot" image={row.asset.image} symbol={symbol} />
          <span aria-hidden="true" className="pb-1 text-2xl text-muted-foreground">
            /
          </span>
          <Leg label="Short perp" image={row.asset.image} symbol={symbol} />
        </h2>
        <p className="text-sm text-muted-foreground">
          Buy {symbol} on Jupiter and short {symbol} on Phoenix. Two quick signatures.
        </p>

        <div className="rounded-md border">
          <dl className="grid grid-cols-2 gap-4 p-4">
            <div>
              <dt className="text-[13px] text-muted-foreground">Estimated APR on capital</dt>
              <dd className={cn("text-3xl font-semibold tabular-nums max-sm:text-2xl", f.aprOnCapital !== null && f.aprOnCapital < 0 ? "text-destructive" : "text-positive")}>
                {f.aprOnCapital === null ? "—" : formatPercent(f.aprOnCapital)}
              </dd>
            </div>
            <div>
              <dt className="text-[13px] text-muted-foreground">Estimated per day</dt>
              <dd className="text-3xl font-semibold tabular-nums max-sm:text-2xl">{formatUsdFine(f.perDayUsd)}</dd>
            </div>
          </dl>
          <dl className="flex flex-col gap-2 border-t p-4 text-[13px]">
            <Detail label="Funding" note={row.avgDays === null ? "current rate" : `${fundingBasisLabel(row)} average`}>
              {formatPercent(fundingAprFromHourlyRate(row.avgHourlyRate))}
            </Detail>
            <Detail label="Next-hour estimate" note="not used in the yield">
              {formatPercent(fundingAprFromHourlyRate(row.nextHourRate))}
            </Detail>
            <Detail label="CoinGecko median" note={row.medianVenues === null ? undefined : `across ${formatInteger(row.medianVenues)} venues`}>
              {lasting ? formatPercent(lasting.medianApr) : "—"}
            </Detail>
            <Detail label="Exit liquidity" note="CoinGecko">
              {row.spotLiquidityUsd === null ? "—" : formatCompactUsd(row.spotLiquidityUsd)}
            </Detail>
            <Detail label="Price basis" note="perp vs spot">
              {basis ? formatPercent(basis.basis, { signed: true, decimals: 2 }) : "—"}
            </Detail>
          </dl>
        </div>

        <p className="flex gap-2 text-[13px] text-muted-foreground">
          <Activity aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {footnote}
        </p>
      </div>

      {picks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t px-5 py-3 max-sm:px-4">
          <span className="text-[13px] text-muted-foreground">Quick picks</span>
          {picks.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={p.key === row.key}
              onClick={() => onPick(p)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-transparent px-2.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-border aria-pressed:bg-muted max-sm:min-h-11"
            >
              <RemoteLogo src={p.asset.image} size={16} />
              {p.asset.symbol}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Leg({ label, image, symbol }: { label: string; image: string; symbol: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <RemoteLogo src={image} size={36} className="size-9" />
      <span className="flex flex-col">
        <span className="text-xs font-normal text-muted-foreground">{label}</span>
        <span className="text-3xl leading-none font-semibold max-sm:text-2xl">{symbol}</span>
      </span>
    </span>
  );
}

function Detail({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt>
        {label}
        {note && <span className="ml-1.5 text-xs text-muted-foreground">{note}</span>}
      </dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** The card's box while Earn loads, the same height as the loaded card. */
export function MarketCardSkeleton() {
  return (
    <div aria-hidden="true" className={cn(CARD, "flex h-[540px] flex-col gap-4 p-5")}>
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-12 w-72" />
      <Skeleton className="h-4 w-80 max-w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
