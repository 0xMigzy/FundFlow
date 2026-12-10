import Link from "next/link";
import { cn } from "cn";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { GradeBadge } from "@/components/grade-badge";
import { RemoteLogo } from "@/components/remote-logo";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { SpotPickGrade } from "@/lib/discover";
import type { SpotPerpPick } from "@/lib/discover-model";
import { formatDays, formatPercent, formatUsd } from "@/lib/math";
import type { PairRow } from "@/lib/scanner-model";

type PickProps = {
  label: string;
  tag?:
    | { text: string; variant: "positive" | "warning" | "secondary" }
    | { grade: SpotPickGrade };
  logo: string;
  title: string;
  big: string;
  bigCaption: string;
  /** Funding, net APR and the like: smaller, under the return on capital. */
  details: string;
  line: string;
  href: string;
  action: string;
};

function Pick({
  label,
  tag,
  logo,
  title,
  big,
  bigCaption,
  details,
  line,
  href,
  action,
}: PickProps) {
  return (
    <li className="flex">
      <Card variant="featured" className="flex-1 gap-2.5 px-6">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-muted-foreground">
            {label}
          </span>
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
          <span className="font-mono text-[28px] font-semibold text-positive">
            {big}
          </span>{" "}
          <span className="text-[13px] text-muted-foreground">
            {bigCaption}
          </span>
        </p>
        <p className="-mt-1.5 text-[13px] text-pretty text-muted-foreground">
          {details}
        </p>
        <p className="text-sm text-pretty text-muted-foreground">{line}</p>
        <PickLink href={href}>{action}</PickLink>
      </Card>
    </li>
  );
}

function PickLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(
        buttonVariants({ variant: "outline" }),
        "mt-auto self-start",
      )}
    >
      <span>
        {children} <span aria-hidden="true">→</span>
      </span>
    </Link>
  );
}

function NoPick({
  label,
  text,
  href,
  action,
}: {
  label: string;
  text: string;
  href: string;
  action: string;
}) {
  return (
    <li className="flex">
      <Card variant="featured" className="flex-1 gap-2.5 px-6">
        <span className="text-[13px] font-semibold text-muted-foreground">
          {label}
        </span>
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
}: {
  spotPerp: SpotPerpPick | null;
  spotPerpGrade: SpotPickGrade | null;
  spotRowsEmpty: boolean;
  perpPerp: PairRow | null;
}) {
  return (
    <div className="flex flex-col gap-2">
      <ul
        aria-label="More ways to earn"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4"
      >
        {spotPerp ? (
          <Pick
            label="Best hedge with USDC margin"
            tag={spotPerpGrade ? { grade: spotPerpGrade } : undefined}
            logo={spotPerp.market.asset.image}
            title={`${spotPerp.market.asset.symbol} · ${spotPerp.market.venue.name}`}
            big={formatPercent(spotPerp.returnOnCapital ?? spotPerp.netApr, {
              signed: true,
            })}
            bigCaption={
              spotPerp.returnOnCapital === null
                ? "net APR"
                : "return on capital"
            }
            details={`Funding ${formatPercent(spotPerp.market.apr, { signed: true })} · net APR ${formatPercent(spotPerp.netApr, { signed: true })} · ≈ ${formatUsd(spotPerp.dailyUsd)} a day on ${formatUsd(spotPerp.amountUsd)} · via CoinGecko`}
            line={`Buy ${spotPerp.market.asset.symbol} on Jupiter, short it on ${spotPerp.market.venue.name}.${
              spotPerp.breakEvenDays === null
                ? ""
                : ` Fees are paid back in ${formatDays(spotPerp.breakEvenDays)}.`
            }`}
            href="/hedges"
            action="See all hedges"
          />
        ) : (
          <NoPick
            label="Best hedge with USDC margin"
            text={
              spotRowsEmpty
                ? "No Phoenix market pays shorts with a spot token that passed the Jupiter checks right now."
                : "No Phoenix and Jupiter hedge pays after fees right now."
            }
            href="/hedges"
            action="See all hedges"
          />
        )}
        {perpPerp ? (
          <Pick
            label="Best funding spread"
            tag={{ text: "Advanced", variant: "secondary" }}
            logo={perpPerp.asset.image}
            title={`${perpPerp.asset.symbol} · ${perpPerp.short.venue.name} vs ${perpPerp.long.venue.name}`}
            big={formatPercent(perpPerp.returnOnCapital ?? perpPerp.netApr, {
              signed: true,
            })}
            bigCaption={
              perpPerp.returnOnCapital === null
                ? "net APR"
                : "return on capital"
            }
            details={`Spread ${formatPercent(perpPerp.spreadApr, { signed: true })} · net APR ${formatPercent(perpPerp.netApr, { signed: true })} · ≈ ${formatUsd(perpPerp.dailyUsd)} a day on ${formatUsd(perpPerp.sizeUsd)} each side · via CoinGecko`}
            line={`Short on ${perpPerp.short.venue.name}, long on ${perpPerp.long.venue.name}. You place both trades yourself.`}
            href="/advanced"
            action="Open Advanced"
          />
        ) : (
          <NoPick
            label="Best funding spread"
            text="No coin pays more funding on a Solana venue than on another venue right now, after fees."
            href="/advanced"
            action="Open Advanced"
          />
        )}
      </ul>
      <CoinGeckoCredit>Rates and checks via</CoinGeckoCredit>
    </div>
  );
}
