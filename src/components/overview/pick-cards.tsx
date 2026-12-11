import Link from "next/link";
import { cn } from "cn";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { GradeBadge } from "@/components/grade-badge";
import { RemoteLogo } from "@/components/remote-logo";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatInteger, formatPercent } from "@/lib/math";
import { EXAMPLE_HOLD_DAYS } from "@/lib/earn-view";
import { earnHref, overviewReturn } from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";

/** Earn's top three hedges, return on capital at the 7-day example hold (EXAMPLE_HOLD_DAYS) and 1× first, each opening Earn on that coin. */
export function PickCards({ rows }: { rows: SpotRow[] }) {
  const hold = `${formatInteger(EXAMPLE_HOLD_DAYS)}-day hold`;
  const returns = rows.map(overviewReturn);
  return (
    <section aria-labelledby="top-picks-title" className="flex flex-col gap-3">
      <h2 id="top-picks-title" className="text-lg font-semibold">
        Top hedges right now
      </h2>
      <ol className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4">
        {rows.map((r, i) => (
          <li key={r.key} className="flex">
            <Card variant={i === 0 ? "featured" : "default"} className="flex-1 gap-2.5 px-6">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-muted-foreground">#{i + 1}</span>
                <GradeBadge state={r} tone="positive" />
              </div>
              <div className="flex items-center gap-2.5">
                <RemoteLogo src={r.asset.image} size={32} />
                <h3 className="text-lg font-semibold text-balance">
                  {r.asset.symbol} · {r.venue.name}
                </h3>
              </div>
              <p>
                <span className="font-mono text-[28px] font-semibold text-positive">
                  {returns[i].returnOnCapital === null ? "—" : `≈${formatPercent(returns[i].returnOnCapital)}`}
                </span>{" "}
                <span className="text-[13px] text-muted-foreground">on capital · {hold}</span>
              </p>
              <p className="-mt-1.5 text-[13px] text-pretty text-muted-foreground">
                Estimate, no leverage · funding {formatPercent(r.apr, { signed: true })} · net APR{" "}
                {formatPercent(returns[i].netApr, { signed: true })} · via CoinGecko
              </p>
              <Link
                href={earnHref(r.asset.symbol)}
                className={cn(buttonVariants({ variant: "outline" }), "mt-auto self-start max-sm:min-h-11")}
              >
                <span>
                  Earn on {r.asset.symbol} <span aria-hidden="true">→</span>
                </span>
              </Link>
            </Card>
          </li>
        ))}
      </ol>
      <CoinGeckoCredit>Rates and checks via</CoinGeckoCredit>
    </section>
  );
}
