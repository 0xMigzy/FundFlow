import Link from "next/link";
import { cn } from "cn";

import { BenchmarkNote } from "@/components/benchmark-note";
import { GradeBadge } from "@/components/grade-badge";
import { RemoteLogo } from "@/components/remote-logo";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Benchmark } from "@/lib/benchmark";
import type { SpotPickGrade } from "@/lib/discover";
import type { SpotPerpPick } from "@/lib/discover-model";
import { aprDifferencePoints, dailyFundingUsd, formatDays, formatPercent, formatUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { SPOT_PERP_SIZE_USD } from "@/lib/venues";

type PickProps = {
  label: string;
  tag?: { text: string; variant: "positive" | "warning" } | { grade: SpotPickGrade };
  logo: string;
  title: string;
  big: string;
  bigCaption: string;
  line: string;
  /** The market median and Phoenix's gap to it, in points. */
  benchmark: { benchmark: Benchmark | null; gapPoints: number | null };
  href: string;
  action: string;
};

function Pick({ label, tag, logo, title, big, bigCaption, line, benchmark, href, action }: PickProps) {
  return (
    <li className="flex">
      <Card variant="featured" className="flex-1 gap-2.5 px-6">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-muted-foreground">{label}</span>
          {tag &&
            ("grade" in tag ? (
              <GradeBadge state={tag.grade} tone="positive" />
            ) : (
              <Badge variant={tag.variant}>{tag.text}</Badge>
            ))}
        </div>
        <div className="flex items-center gap-2.5">
          <RemoteLogo src={logo} size={32} />
          <h2 className="text-lg font-semibold text-balance">{title}</h2>
        </div>
        <p>
          <span className="font-mono text-[28px] font-semibold text-positive">{big}</span>{" "}
          <span className="text-[13px] text-muted-foreground">{bigCaption}</span>
        </p>
        <p className="text-sm text-pretty text-muted-foreground">{line}</p>
        <BenchmarkNote {...benchmark} />
        <PickLink href={href}>{action}</PickLink>
      </Card>
    </li>
  );
}

function PickLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={cn(buttonVariants({ variant: "outline" }), "mt-auto self-start")}>
      <span>
        {children} <span aria-hidden="true">→</span>
      </span>
    </Link>
  );
}

function NoPick({ label, text, href, action }: { label: string; text: string; href: string; action: string }) {
  return (
    <li className="flex">
      <Card variant="featured" className="flex-1 gap-2.5 px-6">
        <span className="text-[13px] font-semibold text-muted-foreground">{label}</span>
        <p className="text-sm text-pretty text-muted-foreground">{text}</p>
        <PickLink href={href}>{action}</PickLink>
      </Card>
    </li>
  );
}

export function PickCards({
  spotPerp,
  spotPerpGrade,
  spotRowsEmpty,
  tradfi,
  benchmarks,
}: {
  spotPerp: SpotPerpPick | null;
  spotPerpGrade: SpotPickGrade | null;
  spotRowsEmpty: boolean;
  tradfi: SpotRow | null;
  benchmarks: Record<string, Benchmark>;
}) {
  const spotBenchmark = spotPerp ? (benchmarks[spotPerp.market.asset.key] ?? null) : null;
  return (
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4">
      {spotPerp ? (
        <Pick
          label="Top Spot + perp"
          tag={spotPerpGrade ? { grade: spotPerpGrade } : undefined}
          logo={spotPerp.market.asset.image}
          title={`${spotPerp.market.asset.symbol} · ${spotPerp.market.venue.name}`}
          big={formatPercent(spotPerp.netApr, { signed: true })}
          bigCaption={`net APR · ≈ ${formatUsd(spotPerp.dailyUsd)} a day on ${formatUsd(spotPerp.amountUsd)}`}
          line={`Buy ${spotPerp.market.asset.symbol} on Jupiter, short it on ${spotPerp.market.venue.name}.${
            spotPerp.breakEvenDays === null ? "" : ` Fees are paid back in ${formatDays(spotPerp.breakEvenDays)}.`
          }`}
          benchmark={{
            benchmark: spotBenchmark,
            gapPoints: spotBenchmark ? aprDifferencePoints(spotPerp.market.apr, spotBenchmark.medianApr) : null,
          }}
          href="/spot-perp"
          action="Open in Spot + perp"
        />
      ) : (
        <NoPick
          label="Top Spot + perp"
          text={
            spotRowsEmpty
              ? "No Phoenix market pays shorts with a spot token that passed the Jupiter checks right now."
              : "No Phoenix and Jupiter hedge pays after fees right now."
          }
          href="/spot-perp"
          action="Open in Spot + perp"
        />
      )}
      {tradfi ? (
        <Pick
          label="Top TradFi"
          tag={
            tradfi.flags.includes("marketClosed")
              ? { text: "Market closed", variant: "warning" }
              : { grade: { grade: tradfi.grade, status: tradfi.status, failed: tradfi.failed } }
          }
          logo={tradfi.asset.image}
          title={`${tradfi.asset.symbol} · ${tradfi.venue.name}`}
          big={formatPercent(tradfi.netApr, { signed: true })}
          bigCaption={`net APR · ≈ ${formatUsd(dailyFundingUsd(SPOT_PERP_SIZE_USD, tradfi.hourlyRate))} a day on ${formatUsd(SPOT_PERP_SIZE_USD)}`}
          line={`${tradfi.asset.name}, hedged with its tokenised version on Jupiter.${
            tradfi.flags.includes("marketClosed") ? " The US market is closed, so prices can jump at the open." : ""
          }`}
          benchmark={{ benchmark: tradfi.benchmark, gapPoints: tradfi.benchmark?.gapPoints ?? null }}
          href="/spot-perp"
          action="Open in Spot + perp"
        />
      ) : (
        <NoPick
          label="Top TradFi"
          text="No stock or commodity on Phoenix pays after fees with a spot token on Jupiter right now."
          href="/spot-perp"
          action="Open in Spot + perp"
        />
      )}
    </ul>
  );
}
