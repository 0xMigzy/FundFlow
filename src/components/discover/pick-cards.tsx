import Link from "next/link";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { RemoteLogo } from "@/components/remote-logo";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { SpotPickGrade } from "@/lib/discover";
import type { SpotPerpPick } from "@/lib/discover-model";
import { dailyFundingUsd, formatDays, formatPercent, formatUsd } from "@/lib/math";
import type { PairRow, SpotRow } from "@/lib/scanner-model";
import { SPOT_PERP_SIZE_USD } from "@/lib/venues";

type PickProps = {
  label: string;
  tag?: { text: string; variant: "positive" | "warning" | "secondary" } | { grade: SpotPickGrade };
  logo: string;
  title: string;
  big: string;
  bigCaption: string;
  line: string;
  href: string;
  action: string;
};

function Pick({ label, tag, logo, title, big, bigCaption, line, href, action }: PickProps) {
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
  perpPerp,
  tradfi,
}: {
  spotPerp: SpotPerpPick | null;
  spotPerpGrade: SpotPickGrade | null;
  spotRowsEmpty: boolean;
  perpPerp: PairRow | null;
  tradfi: SpotRow | null;
}) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4">
      {spotPerp ? (
        <Pick
          label="Top Spot + perp"
          tag={spotPerpGrade ? { grade: spotPerpGrade } : undefined}
          logo={spotPerp.market.asset.image}
          title={`${spotPerp.market.asset.symbol} · ${spotPerp.market.venue.name}`}
          big={formatPercent(spotPerp.netApr, { signed: true })}
          bigCaption={`net APR · ≈ ${formatUsd(spotPerp.dailyUsd)} a day on ${formatUsd(spotPerp.amountUsd)}${
            spotPerp.returnOnCapital === null ? "" : ` · return on capital ${formatPercent(spotPerp.returnOnCapital, { signed: true })}`
          }`}
          line={`Buy ${spotPerp.market.asset.symbol} on Jupiter, short it on ${spotPerp.market.venue.name}.${
            spotPerp.breakEvenDays === null ? "" : ` Fees are paid back in ${formatDays(spotPerp.breakEvenDays)}.`
          }`}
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
      {perpPerp ? (
        <Pick
          label="Top Perp + perp"
          tag={{ text: "Advanced", variant: "secondary" }}
          logo={perpPerp.asset.image}
          title={`${perpPerp.asset.symbol} · ${perpPerp.short.venue.name} vs ${perpPerp.long.venue.name}`}
          big={formatPercent(perpPerp.spreadApr, { signed: true })}
          bigCaption={`spread APR · ≈ ${formatUsd(perpPerp.dailyUsd)} a day on ${formatUsd(perpPerp.sizeUsd)} each side`}
          line={`Short on ${perpPerp.short.venue.name}, long on ${perpPerp.long.venue.name}. Net APR ${formatPercent(perpPerp.netApr, { signed: true })}${
            perpPerp.returnOnCapital === null ? "" : `, return on capital ${formatPercent(perpPerp.returnOnCapital, { signed: true })}`
          }. You place both trades yourself.`}
          href="/perp-perp"
          action="Open in Perp + perp"
        />
      ) : (
        <NoPick
          label="Top Perp + perp"
          text="No coin pays more funding on Phoenix, Pacifica or BULK than on another of them right now."
          href="/perp-perp"
          action="Open in Perp + perp"
        />
      )}
      {tradfi ? (
        <Pick
          label="Top TradFi"
          tag={
            tradfi.flags.includes("marketClosed")
              ? { text: "Market closed", variant: "warning" }
              : { grade: { grade: tradfi.grade, status: tradfi.status, failed: tradfi.failed, summary: tradfi.summary } }
          }
          logo={tradfi.asset.image}
          title={`${tradfi.asset.symbol} · ${tradfi.venue.name}`}
          big={formatPercent(tradfi.netApr, { signed: true })}
          bigCaption={`net APR · ≈ ${formatUsd(dailyFundingUsd(SPOT_PERP_SIZE_USD, tradfi.hourlyRate))} a day on ${formatUsd(SPOT_PERP_SIZE_USD)}${
            tradfi.returnOnCapital === null ? "" : ` · return on capital ${formatPercent(tradfi.returnOnCapital, { signed: true })}`
          }`}
          line={`${tradfi.asset.name}, hedged with its tokenised version on Jupiter.${
            tradfi.flags.includes("marketClosed") ? " The US market is closed, so prices can jump at the open." : ""
          }`}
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
