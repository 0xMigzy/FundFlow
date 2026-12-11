import { formatDecimalDays, formatUsd, formatUsdFine } from "@/lib/math";
import { DEPOSIT_USD, perThousandFigures, type WithReturn } from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b py-1.5 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right tabular-nums">{children}</dd>
    </div>
  );
}

/** $1,000 in today's best hedge: how it splits, a day's funding, the fees and the payback. */
function WorkedExample({ best }: { best: WithReturn<SpotRow> }) {
  const { row } = best;
  const symbol = row.asset.symbol;
  const venue = row.venue.name;
  const f = perThousandFigures(row, best.returnOnCapital);
  return (
    <div className="flex flex-col gap-2">
      <p>
        For example, {formatUsd(DEPOSIT_USD)} in today&apos;s best hedge, {symbol}, at today&apos;s funding:
      </p>
      <dl className="max-w-md">
        <Line label={`Buy ${symbol} on Jupiter`}>{formatUsd(f.legUsd)}</Line>
        <Line label={`Short ${symbol} on ${venue}`}>{formatUsd(f.legUsd)}</Line>
        <Line label={`USDC margin on ${venue}`}>{formatUsd(f.marginUsd)}</Line>
        <Line label="One day's funding">{formatUsdFine(f.dayEarnedUsd)}</Line>
        <Line label="Fees to open and close">{formatUsdFine(f.feesUsd)}</Line>
        {f.breakEvenDays !== null && Number.isFinite(f.breakEvenDays) && (
          <Line label="Fees paid back in">{formatDecimalDays(f.breakEvenDays)}</Line>
        )}
      </dl>
    </div>
  );
}

/** Collapsed: how the hedge works in a few sentences, then a worked example from the best hedge when there is one. */
export function HowItWorks({ best }: { best: WithReturn<SpotRow> | null }) {
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer py-3 text-base font-medium">How it works</summary>
      <div className="flex flex-col gap-4 pt-1">
        <p className="max-w-prose text-pretty">
          You buy a coin on Jupiter and short the same amount on Phoenix, so moves in its price cancel out: a price-neutral hedge.
          Two quick signatures: buy on Jupiter, then short on Phoenix. FundFlow checks both with CoinGecko data before you sign. While
          more traders bet on the price rising, Phoenix pays the short side funding every hour. Fees to open and close are paid once,
          so it makes money once funding has paid them back, and you can close both from Portfolio at any time.
        </p>
        {best && <WorkedExample best={best} />}
      </div>
    </details>
  );
}
