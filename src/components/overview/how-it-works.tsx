import { ArrowDownRight, ArrowRightLeft, ArrowUpRight, ChartLine, Search, ShieldCheck } from "lucide-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { RemoteLogo } from "@/components/remote-logo";
import { hedgeCheckList } from "@/components/scanner/check-list";
import { CheckPills } from "@/components/scanner/check-pills";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { HowItWorksFigures } from "@/lib/overview-model";
import { formatInteger, formatPercent, formatUsd, shareOfMax } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** A step's worked example; `tag` says what kind of figure it is ("Estimate", "via CoinGecko"). */
function Figure({ title, tag, children }: { title: string; tag: string; children: React.ReactNode }) {
  return (
    <figure className="mt-3.5 rounded-lg bg-muted px-3.5 py-3">
      <figcaption className="mb-2.5 flex items-baseline justify-between gap-2 text-xs">
        <span className="font-semibold text-foreground">{title}</span>
        <span className="text-right text-muted-foreground">{tag}</span>
      </figcaption>
      {children}
    </figure>
  );
}

type FigureProps = { row: SpotRow; figures: HowItWorksFigures; venueLogos: Record<string, string> };

function RatesFigure({ row, figures, venueLogos }: FigureProps) {
  return (
    <Figure title={`${row.asset.symbol} funding APR`} tag="Estimate · via CoinGecko">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-2 text-[13px]">
        {figures.rates.map((r, i) => (
          <div key={r.venue.id} className="contents">
            <span className={cn("flex items-center gap-1.5", i === 0 && "font-semibold")}>
              {venueLogos[r.venue.id] && <RemoteLogo src={venueLogos[r.venue.id]} size={16} />}
              {r.venue.name}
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

function JudgeFigure({ row }: FigureProps) {
  return (
    <Figure title={`${row.asset.symbol} checks`} tag="Measured">
      <div className="flex flex-col gap-2.5 text-[13px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Grade</span>
          <GradeBadge state={row} />
        </div>
        <CheckPills lines={hedgeCheckList(row.checks, { tokenised: row.asset.kind === "rwa" })} />
      </div>
    </Figure>
  );
}

function Leg({ side, children, usd }: { side: "long" | "short" | "margin"; children: React.ReactNode; usd: number }) {
  const Icon = side === "short" ? ArrowDownRight : ArrowUpRight;
  return (
    <div className="flex items-center gap-2">
      <span
        className={cn(
          "inline-flex min-w-[58px] flex-none items-center gap-1 rounded-sm px-2 py-px text-xs font-semibold",
          side === "long" && "bg-positive-bg text-positive",
          side === "short" && "bg-[color-mix(in_srgb,var(--negative)_12%,var(--card))] text-negative",
          side === "margin" && "bg-card text-foreground"
        )}
      >
        {side !== "margin" && <Icon aria-hidden="true" className="size-3" strokeWidth={2.5} />}
        {side === "long" ? "Buy" : side === "short" ? "Short" : "Margin"}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
      <span className="font-mono">{formatUsd(usd)}</span>
    </div>
  );
}

function HedgeFigure({ row, figures }: FigureProps) {
  const { hedge } = figures;
  const symbol = row.asset.symbol;
  return (
    <Figure title={`One transaction on ${formatUsd(hedge.spotUsd)}`} tag="Estimate">
      <div className="flex flex-col gap-2 text-[13px]">
        <Leg side="long" usd={hedge.spotUsd}>
          {symbol} spot · Jupiter
        </Leg>
        <Leg side="short" usd={hedge.perpUsd}>
          {symbol} perp · {row.venue.name}
        </Leg>
        <Leg side="margin" usd={hedge.marginUsd}>
          USDC · {row.venue.name}
        </Leg>
        <div className="flex flex-col gap-1 border-t border-dashed border-input pt-2">
          <span className="flex justify-between gap-2">
            <span className="text-muted-foreground">Capital</span>
            <span className="font-mono">{formatUsd(hedge.capitalUsd)}</span>
          </span>
          <span className="flex justify-between gap-2">
            <span className="text-muted-foreground">Open and close fees</span>
            <span className="font-mono">{formatUsd(hedge.feesUsd)}</span>
          </span>
          <span className="flex justify-between gap-2">
            <span className="text-muted-foreground">Net price exposure</span>
            <span className="font-mono font-semibold">≈ {formatUsd(hedge.exposureUsd)}</span>
          </span>
        </div>
      </div>
    </Figure>
  );
}

function HoldFigure({ figures }: FigureProps) {
  const { hold } = figures;
  const days = formatInteger(hold.days);
  const max = hold.earnedUsd;
  const bars = hold.cumulativeUsd.length;
  return (
    <Figure title={`First ${days} days`} tag="Estimate · via CoinGecko">
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-xs whitespace-nowrap text-muted-foreground">Funding earned</div>
          <div className="font-mono text-lg font-semibold text-positive">{formatUsd(hold.earnedUsd, { signed: true })}</div>
        </div>
        <svg
          width="112"
          height="36"
          viewBox="0 0 112 36"
          role="img"
          aria-label={`Funding earned grows to ${formatUsd(hold.earnedUsd)} over ${days} days`}
          className="flex-none text-positive"
        >
          <g fill="currentColor">
            {hold.cumulativeUsd.map((v, i) => {
              const h = Math.max(2, shareOfMax(v, max) * 36);
              return (
                <rect key={i} x={i * 16} y={36 - h} width="12" height={h} rx="2" opacity={0.35 + (0.65 * i) / (bars - 1)} />
              );
            })}
          </g>
        </svg>
      </div>
      <div className="mt-2.5 flex flex-col gap-0.5 border-t border-dashed border-input pt-2 text-[13px]">
        <span>
          Net after {formatUsd(hold.feesUsd)} fees <b className="font-mono font-semibold">{formatUsd(hold.netUsd, { signed: true })}</b>
        </span>
        {hold.returnOnCapital !== null && (
          <span className="text-muted-foreground">
            <span className="font-mono font-semibold text-foreground">≈{formatPercent(hold.returnOnCapital)}</span> on capital · {days}-day
            hold
          </span>
        )}
      </div>
    </Figure>
  );
}

const STEPS = [
  {
    icon: Search,
    title: "Find",
    text: "FundFlow looks for coins whose Phoenix perp pays shorts more than every fee costs.",
    figure: RatesFigure,
  },
  {
    icon: ShieldCheck,
    title: "Judge",
    text: "CoinGecko checks every hedge. Each one gets a grade from its funding history, liquidity and price gap.",
    figure: JudgeFigure,
  },
  {
    icon: ArrowRightLeft,
    title: "Earn",
    text: "Buy the coin on Jupiter and short it on Phoenix in one transaction: it fills in full or not at all. Price moves cancel out.",
    figure: HedgeFigure,
  },
  {
    icon: ChartLine,
    title: "Track",
    text: "Funding arrives every hour. Watch it in Portfolio and close both legs in one click.",
    figure: HoldFigure,
  },
];

/** Four steps, worked through with Earn's best hedge; steps only while no hedge pays. */
export function HowItWorks({
  row,
  figures,
  venueLogos,
}: {
  row: SpotRow | null;
  figures: HowItWorksFigures | null;
  venueLogos: Record<string, string>;
}) {
  return (
    <section id="how-it-works" aria-labelledby="how-it-works-title" className="scroll-mt-20">
      <Card>
        <CardHeader>
          <CardTitle render={<h2 id="how-it-works-title" />}>How it works</CardTitle>
          <CardDescription className="text-sm">
            {row ? `Worked through with today's best hedge, ${row.asset.symbol} on ${row.venue.name}.` : "Find, judge, earn and track, in four steps."}
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-2">
          <ol className="grid grid-cols-4 gap-7 max-[1100px]:grid-cols-2 max-[860px]:grid-cols-1 max-[860px]:gap-0">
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
                      className="-mr-7 h-px flex-auto bg-[color-mix(in_srgb,var(--accent-foreground)_35%,var(--border))] group-last/step:invisible min-[861px]:max-[1100px]:group-even/step:invisible max-[860px]:my-1.5 max-[860px]:mr-0 max-[860px]:h-auto max-[860px]:min-h-4 max-[860px]:w-px max-[860px]:group-last/step:hidden"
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
                    {row && figures && <Fig row={row} figures={figures} venueLogos={venueLogos} />}
                  </div>
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>
    </section>
  );
}
