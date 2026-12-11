"use client";

import { CircleCheck, CircleMinus, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import type { CheckLine, CheckState } from "@/components/scanner/check-list";
import { TradeLink } from "@/components/scanner/parts";
import { rowEstimates } from "@/lib/earn-view";
import { STEADY_MIN_POSITIVE_SHARE } from "@/lib/grades";
import { formatInteger, formatPercent, formatUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** Descriptive names for the CoinGecko checks. */
const CHECK_NAME: Record<CheckLine["key"], string> = {
  lasting: "Cross-venue funding comparison",
  exit: "Exit liquidity",
  basis: "Price basis (spot vs perp)",
  peg: "Peg",
};

const STATE_ICON = { pass: CircleCheck, warn: TriangleAlert, none: CircleMinus } as const;
const STATE_TONE: Record<CheckState, string> = { pass: "text-positive", warn: "text-warning", none: "text-muted-foreground" };
const STATE_WORD: Record<CheckState, string> = { pass: "Passed", warn: "Warning", none: "No data" };

function persistence(row: SpotRow): { state: CheckState; detail: string } {
  const steady = row.failed.find((f) => f.check === "steady");
  if (steady) return { state: "warn", detail: steady.reason };
  if (row.status === "building") return { state: "none", detail: "FundFlow is still collecting 7 days of hourly funding history." };
  return { state: "pass", detail: `Shorts were paid in at least ${formatPercent(STEADY_MIN_POSITIVE_SHARE, { decimals: 0 })} of the last 7 days' hours, at a steady rate.` };
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("text-right font-mono tabular-nums", tone)}>{value}</dd>
    </div>
  );
}

function Check({ name, state, detail }: { name: string; state: CheckState; detail: string }) {
  const Icon = STATE_ICON[state];
  return (
    <li className="flex gap-2">
      <Icon aria-hidden="true" className={cn("mt-0.5 size-4 flex-none", STATE_TONE[state])} />
      <span>
        <span className="font-medium">{name}</span>
        <span className="sr-only">: {STATE_WORD[state]}</span>
        <span className="block text-muted-foreground">{detail}</span>
      </span>
    </li>
  );
}

/** A row's breakdown at the size and hold: both legs, capital, income, fees, net, the checks, warnings and Phoenix. */
export function OpportunityDetails({
  row,
  lines,
  amountUsd,
  holdDays,
}: {
  row: SpotRow;
  lines: CheckLine[];
  amountUsd: number;
  holdDays: number;
}) {
  const e = rowEstimates(row, amountUsd, holdDays);
  const spot = row.marginOption ? row.margin : row.asset.symbol;
  const over = `over ${formatInteger(holdDays)} days`;
  const p = persistence(row);
  const warnings = row.failed.filter((f) => f.check !== "steady").map((f) => f.reason);
  return (
    <div className="grid grid-cols-1 gap-x-8 gap-y-4 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <section aria-label={`Estimates for ${row.asset.symbol}`}>
        <h3 className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">At {formatUsd(amountUsd)} per leg</h3>
        <dl className="divide-y">
          <Figure label={`Buy ${spot} on Jupiter`} value={formatUsd(e.spotUsd)} />
          <Figure label={`Short ${row.symbol} on Phoenix`} value={formatUsd(e.shortUsd)} />
          <Figure label="Estimated total capital" value={formatUsd(e.capitalUsd)} />
          <Figure label={`Funding income ${over}`} value={formatUsd(e.fundingUsd, { signed: true })} tone={e.fundingUsd < 0 ? "text-destructive" : undefined} />
          {row.stakingYield !== null && (
            <Figure label={`Staking rewards (${formatPercent(row.stakingYield)} a year)`} value={formatUsd(e.stakingUsd, { signed: true })} />
          )}
          <Figure label="Trading fees, open and close" value={formatUsd(-e.feesUsd, { signed: true })} />
          <Figure
            label={`Net profit ${over}`}
            value={formatUsd(e.netUsd, { signed: true })}
            tone={cn("font-semibold", e.netUsd > 0 ? "text-positive" : e.netUsd < 0 ? "text-destructive" : undefined)}
          />
        </dl>
        <p className="mt-1 text-xs text-muted-foreground">Estimates at today&apos;s rate; funding changes hourly and isn&apos;t guaranteed.</p>
      </section>
      <section aria-label={`Checks for ${row.asset.symbol}`} className="flex flex-col gap-3">
        <ul className="flex flex-col gap-2.5">
          <Check name="Funding persistence" state={p.state} detail={p.detail} />
          {lines.map((l) => (
            <Check key={l.key} name={l.key === "peg" ? l.label : CHECK_NAME[l.key]} state={l.state} detail={l.detail} />
          ))}
        </ul>
        {warnings.length > 0 && (
          <div role="note" className="rounded-lg border border-warning/40 bg-warning/5 p-3">
            <p className="flex items-center gap-1.5 font-medium">
              <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
              Risk warnings
            </p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        )}
        <TradeLink href={row.marketUrl} srText={`short ${row.asset.symbol} on Phoenix`} className="self-start">
          Trade on Phoenix
        </TradeLink>
      </section>
    </div>
  );
}
