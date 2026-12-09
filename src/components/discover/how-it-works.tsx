import { ArrowDownRight, ArrowRightLeft, ArrowUpRight, ChartLine, Search, ShieldCheck, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { RemoteLogo } from "@/components/remote-logo";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { HowItWorksFigures } from "@/lib/discover-model";
import { formatPercent, formatUsd, shareOfMax } from "@/lib/math";

function Figure({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <figure className="mt-3.5 rounded-lg bg-muted px-3.5 py-3">
      <figcaption className="mb-2.5 flex items-baseline justify-between gap-2 text-xs">
        <span className="font-semibold text-foreground">{title}</span>
        <span className="text-muted-foreground">Estimate</span>
      </figcaption>
      {children}
    </figure>
  );
}

type FigureProps = { figures: HowItWorksFigures; venueLogos: Record<string, string> };

function RatesFigure({ figures, venueLogos }: FigureProps) {
  return (
    <Figure title={`${figures.asset.symbol} funding APR`}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-2 text-[13px]">
        {figures.rates.map((r, i) => (
          <div key={r.name} className="contents">
            <span className={cn("flex items-center gap-1.5", i === 0 && "font-semibold")}>
              {r.venueId && venueLogos[r.venueId] && <RemoteLogo src={venueLogos[r.venueId]} size={16} />}
              {r.name}
            </span>
            <span aria-hidden="true" className="h-1.5 rounded-full bg-card">
              <span
                className={cn("block h-full rounded-[inherit]", i === 0 ? "bg-positive" : "bg-input")}
                style={{ width: `${r.share * 100}%` }}
              />
            </span>
            <span
              className={cn(
                "font-mono",
                i === 0 && "font-semibold text-positive",
                r.apr < 0 && "text-destructive"
              )}
            >
              {formatPercent(r.apr)}
            </span>
          </div>
        ))}
      </div>
    </Figure>
  );
}

function HedgeFigure({ figures }: FigureProps) {
  const { hedge, asset } = figures;
  return (
    <Figure title={`One ${asset.symbol} hedge`}>
      <div className="flex flex-col gap-2 text-[13px]">
        <div className="flex items-center gap-2">
          <span className="inline-flex min-w-[58px] flex-none items-center gap-1 rounded-sm bg-positive-bg px-2 py-px text-xs font-semibold text-positive">
            <ArrowUpRight aria-hidden="true" className="size-3" strokeWidth={2.5} />
            Long
          </span>
          <span className="min-w-0 flex-1">{asset.symbol} spot · Jupiter</span>
          <span className="font-mono">{formatUsd(hedge.spotUsd)}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex min-w-[58px] flex-none items-center gap-1 rounded-sm bg-[color-mix(in_srgb,var(--negative)_12%,var(--card))] px-2 py-px text-xs font-semibold text-negative">
            <ArrowDownRight aria-hidden="true" className="size-3" strokeWidth={2.5} />
            Short
          </span>
          <span className="min-w-0 flex-1">
            {asset.symbol} perp · {hedge.perp.venue.name}
          </span>
          <span className="font-mono">{formatUsd(hedge.perpUsd)}</span>
        </div>
        <div className="flex justify-between gap-2 border-t border-dashed border-input pt-2">
          <span className="text-muted-foreground">Net price exposure</span>
          <span className="font-mono font-semibold">≈ {formatUsd(hedge.exposureUsd)}</span>
        </div>
      </div>
    </Figure>
  );
}

function WeekFigure({ figures }: FigureProps) {
  const { week } = figures;
  const max = week.earnedUsd;
  return (
    <Figure title="First 7 days">
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-xs whitespace-nowrap text-muted-foreground">Funding earned</div>
          <div className="font-mono text-lg font-semibold text-positive">{formatUsd(week.earnedUsd, { signed: true })}</div>
        </div>
        <svg
          width="112"
          height="36"
          viewBox="0 0 112 36"
          role="img"
          aria-label={`Funding earned grows from ${formatUsd(week.cumulativeUsd[0])} on day 1 to ${formatUsd(week.earnedUsd)} on day 7`}
          className="flex-none text-positive"
        >
          <g fill="currentColor">
            {week.cumulativeUsd.map((v, i) => {
              const h = Math.max(2, shareOfMax(v, max) * 36);
              return (
                <rect key={i} x={i * 16} y={36 - h} width="12" height={h} rx="2" opacity={0.35 + (0.65 * i) / 6} />
              );
            })}
          </g>
        </svg>
      </div>
      <div className="mt-2.5 border-t border-dashed border-input pt-2 text-[13px]">
        Net after {formatUsd(week.feesUsd)} fees{" "}
        <b className="font-mono font-semibold">{formatUsd(week.netUsd, { signed: true })}</b>
      </div>
    </Figure>
  );
}

const STEPS = [
  {
    icon: Search,
    title: "Find",
    text: "Compare Phoenix's funding with the market median across other venues, from CoinGecko.",
    figure: RatesFigure,
  },
  {
    icon: ArrowRightLeft,
    title: "Hedge",
    text: "Buy the coin on Jupiter and short it on Phoenix in one transaction, so price moves cancel out.",
    figure: HedgeFigure,
  },
  {
    icon: ChartLine,
    title: "Track",
    text: "Watch funding earned, net PnL and margin health in Portfolio, and close both legs in one transaction.",
    figure: WeekFigure,
  },
];

export function HowItWorks({
  figures,
  venueLogos,
}: {
  figures: HowItWorksFigures | null;
  venueLogos: Record<string, string>;
}) {
  return (
    <section aria-labelledby="how-it-works-title">
    <Card>
      <CardHeader>
        <CardTitle render={<h2 id="how-it-works-title" />}>How it works</CardTitle>
        <CardDescription className="text-sm">Find the rate, hedge out the price, collect the funding.</CardDescription>
      </CardHeader>
      <CardContent className="mt-2 flex flex-col gap-5">
        <ol className="grid grid-cols-3 gap-7 max-[860px]:grid-cols-1 max-[860px]:gap-0">
          {STEPS.map((step, i) => {
            const Icon = step.icon;
            const Fig = step.figure;
            return (
              <li
                key={step.title}
                className="group/step max-[860px]:grid max-[860px]:grid-cols-[40px_minmax(0,1fr)] max-[860px]:gap-x-3.5"
              >
                <div className="mb-3.5 flex items-center gap-3 max-[860px]:m-0 max-[860px]:flex-col max-[860px]:gap-0">
                  <span
                    aria-hidden="true"
                    className="inline-flex size-10 flex-none items-center justify-center rounded-lg bg-accent text-accent-foreground"
                  >
                    <Icon className="size-5" />
                  </span>
                  <span
                    aria-hidden="true"
                    className="-mr-7 h-px flex-auto bg-[color-mix(in_srgb,var(--accent-foreground)_35%,var(--border))] group-last/step:invisible max-[860px]:my-1.5 max-[860px]:mr-0 max-[860px]:h-auto max-[860px]:min-h-4 max-[860px]:w-px max-[860px]:group-last/step:hidden"
                  />
                </div>
                <div className="max-[860px]:pb-6 max-[860px]:group-last/step:pb-0">
                  <p aria-hidden="true" className="font-mono text-xs tracking-[.08em] text-muted-foreground">
                    0{i + 1}
                  </p>
                  <h3 className="mt-0.5 mb-1 text-base font-semibold text-balance">
                    <span className="sr-only">Step {i + 1}: </span>
                    {step.title}
                  </h3>
                  <p className="text-sm text-pretty text-muted-foreground">{step.text}</p>
                  {figures && <Fig figures={figures} venueLogos={venueLogos} />}
                </div>
              </li>
            );
          })}
        </ol>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-x-6 gap-y-2.5 border-t pt-4 text-[13px] text-muted-foreground">
          <p className="flex gap-2">
            <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 flex-none text-positive" />
            <span>
              <b className="font-semibold text-foreground">Non-custodial.</b> You sign every trade in your own wallet.
              FundFlow never holds your funds or keys and can&apos;t withdraw.
            </span>
          </p>
          <p className="flex gap-2">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
            <span>
              <b className="font-semibold text-foreground">Funding can change or flip.</b> Rates move every hour and can
              turn negative, and fees, liquidation or venue failure can cause losses. Estimates use today&apos;s rates
              and are not a forecast or advice.
            </span>
          </p>
        </div>
      </CardContent>
    </Card>
    </section>
  );
}
