import Link from "next/link";
import { cn } from "cn";

import { buttonVariants } from "@/components/ui/button";
import { formatDecimalDays, formatUsdFine } from "@/lib/math";
import { earnHref, perThousandFigures, type Paying } from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";

const BOX = "flex flex-col items-start gap-4 rounded-md border p-5 max-sm:p-4";

function Figure({ children }: { children: React.ReactNode }) {
  return <span className="font-semibold tabular-nums">{children}</span>;
}

/** The trade in one sentence, with Earn's figures for $1,000 deposited, and the page's one main button. */
export function BestHedge({ best }: { best: Paying<SpotRow> & { unproven: boolean } }) {
  const { row } = best;
  const symbol = row.asset.symbol;
  const f = perThousandFigures(row, best.returnOnCapital);
  const payback = f.breakEvenDays !== null && Number.isFinite(f.breakEvenDays) ? formatDecimalDays(f.breakEvenDays) : null;
  return (
    <div className={BOX}>
      <p className="text-lg text-pretty">
        Buy {symbol} on Jupiter and short it on {row.venue.name}. Together they pay about <Figure>{formatUsdFine(f.perDayUsd)}</Figure> a
        day per $1,000 deposited. Fees are <Figure>{formatUsdFine(f.feesUsd)}</Figure>
        {payback ? (
          <>
            , paid back in <Figure>{payback}</Figure>.
          </>
        ) : (
          "."
        )}
        {best.unproven && " This one is new and unproven: funding may not last."}
      </p>
      <Link href={earnHref(symbol)} className={cn(buttonVariants({ size: "lg" }), "max-sm:min-h-11")}>
        Earn on {symbol}
      </Link>
    </div>
  );
}

/** No hedge to lead with: nothing pays, or only high-risk ones do. */
export function NoHedge({ highRiskOnly }: { highRiskOnly: boolean }) {
  return (
    <div className={BOX}>
      <p className="text-lg text-pretty">
        Nothing worth opening right now.{highRiskOnly && " Every hedge that pays today is high risk."}
      </p>
      <Link href="/scan" className={cn(buttonVariants({ variant: "outline" }), "max-sm:min-h-11")}>
        See every rate on Scan
      </Link>
    </div>
  );
}

/** The box while market data fails. */
export function HedgeBox({ children }: { children: React.ReactNode }) {
  return <div className={BOX}>{children}</div>;
}
