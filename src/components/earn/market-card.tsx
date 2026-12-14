"use client";

import { Activity, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { costAt, fundingAprs } from "@/components/earn/figures";
import { InfoTip } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import { carryRiskIssues, flagLabels } from "@/components/scan/figures";
import { RiskLine } from "@/components/risk-line";
import { basisText } from "@/lib/hedge-checks";
import { fundingBasisLabel, lastingLabel, netRocOf } from "@/lib/earn-view";
import { LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD } from "@/lib/grades";
import { formatCompactUsd, formatDecimalDays, formatInteger, formatLeverage, formatPercent, formatUsd } from "@/lib/math";
import type { Flag, SpotRow } from "@/lib/scanner-model";

export const CARD = "rounded-lg border bg-card shadow-sm";
const DASH = "—";

/** Why each flag matters; a funding flip reads as its direction ("Turned negative in the last day"). */
function flagText(row: SpotRow, f: Flag): string {
  if (f === "thinBook") {
    return `Thin Phoenix book: open interest under ${formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)} or 24h volume under ${formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)}, so getting out can cost more.`;
  }
  if (f === "marketClosed") return "US market closed: the price can jump when trading opens.";
  return `${flagLabels({ flags: [f], hourlyRate: row.hourlyRate })[0]}.`;
}

/** The selected market at a glance: picker, Phoenix's mark, funding, the estimated net ROC and break-even at the ticket's choices. */
export function MarketSummary({
  row,
  picker,
  amountUsd,
  leverage,
}: {
  row: SpotRow;
  picker: React.ReactNode;
  /** The ticket's size per leg; null while it isn't valid. */
  amountUsd: number | null;
  leverage: number;
}) {
  const aprs = fundingAprs(row);
  const roc = netRocOf(row, leverage);
  const breakEven = amountUsd === null ? null : costAt(row, amountUsd).breakEvenDays;
  const basis = fundingBasisLabel(row);

  return (
    <section aria-label={`${row.asset.symbol} market`} className={cn(CARD, "flex flex-col gap-4 p-5 max-sm:p-4")}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        {picker}
        <dl className="flex flex-col sm:items-end">
          <dt className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
            Phoenix mark price
            <InfoTip label="About the mark price">Phoenix&apos;s price for the perp, from its ticker. The short opens near it.</InfoTip>
          </dt>
          <dd className="text-lg font-semibold tabular-nums">{row.markPriceUsd === null ? DASH : formatUsd(row.markPriceUsd)}</dd>
          {row.markPriceUsd === null && <dd className="text-xs text-muted-foreground">Phoenix&apos;s ticker isn&apos;t reporting it right now.</dd>}
        </dl>
      </div>

      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground" />
          Buy {row.asset.symbol} on <b className="font-semibold">Jupiter</b>
        </span>
        <span aria-hidden="true" className="text-muted-foreground">
          +
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground" />
          Short {row.asset.symbol} on <b className="font-semibold">Phoenix</b>
        </span>
      </p>

      <dl className="grid grid-cols-1 divide-y rounded-md border sm:grid-cols-[1.4fr_1fr_1fr] sm:divide-x sm:divide-y-0">
        <Stat
          label="Est. net ROC"
          tip="Yearly return on all the money the hedge ties up (spot plus margin) at this leverage. Assumes a 7-day hold at the 7-day average funding, after the fees to open and close."
          value={roc === null ? DASH : formatPercent(roc)}
          tone={roc === null ? undefined : roc < 0 ? "negative" : "positive"}
          note={`at ${formatLeverage(leverage)} · 7-day example`}
          lead
        />
        <Stat
          label="Funding APR"
          tip="The yearly rate the short is paid on its size, averaged from Phoenix's hourly funding. This isn't your return on capital."
          value={formatPercent(aprs.average)}
          tone={aprs.average < 0 ? "negative" : undefined}
          note={`${basis === "now" ? "Current rate (no history yet)" : `${basis} average`} · next hour ${formatPercent(aprs.nextHour)}`}
        />
        <Stat
          label="Break-even"
          tip="Days of average funding that pay back every fee to open and close."
          value={amountUsd === null ? DASH : breakEven === null ? "Not at this funding" : formatDecimalDays(breakEven)}
          note={amountUsd === null ? "Enter a valid size" : `at ${formatUsd(amountUsd)} per leg`}
        />
      </dl>

      <p className="flex gap-2 text-[13px] text-muted-foreground">
        <Activity aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        Estimates use the {basis === "now" ? "current rate" : `${basis} average`}. Funding changes every hour.
      </p>
    </section>
  );
}

function Stat({ label, tip, value, note, tone, lead = false }: { label: string; tip: string; value: string; note: string; tone?: "positive" | "negative"; lead?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 p-4">
      <dt className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
        {label}
        <InfoTip label={`About ${label}`}>{tip}</InfoTip>
      </dt>
      <dd
        className={cn(
          "font-semibold tabular-nums",
          lead ? "text-3xl" : "text-lg",
          tone === "positive" && "text-positive",
          tone === "negative" && "text-destructive"
        )}
      >
        {value}
      </dd>
      <dd className="text-xs text-muted-foreground">{note}</dd>
    </div>
  );
}

/** Phoenix's open interest, volume and spread, and the spot token's exit liquidity on Solana. */
export function MarketLiquidity({ row }: { row: SpotRow }) {
  return (
    <section aria-labelledby="market-liquidity-title" className={CARD}>
      <h2 id="market-liquidity-title" className="border-b px-5 py-3 font-semibold max-sm:px-4">
        Market liquidity
      </h2>
      <dl className="grid grid-cols-2 gap-4 p-5 text-sm max-sm:p-4 sm:grid-cols-4">
        <Fact label="Open interest" source="Phoenix">
          {formatCompactUsd(row.openInterestUsd)}
        </Fact>
        <Fact label="24h volume" source="Phoenix">
          {formatCompactUsd(row.volume24hUsd)}
        </Fact>
        <Fact label="Spot exit liquidity" source="Top Solana pools, CoinGecko" missing="CoinGecko has no pool data for this token.">
          {row.spotLiquidityUsd === null ? null : formatCompactUsd(row.spotLiquidityUsd)}
        </Fact>
        <Fact label="Phoenix spread" source="Phoenix book" missing="Phoenix's book doesn't report one right now.">
          {row.spreadPercent === null ? null : formatPercent(row.spreadPercent / 100, { decimals: 3 })}
        </Fact>
      </dl>
    </section>
  );
}

function Fact({ label, source, missing, children }: { label: string; source: string; missing?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{children ?? DASH}</dd>
      <dd className="text-xs text-muted-foreground">{children === null && missing ? missing : source}</dd>
    </div>
  );
}

/** What can go wrong: the risk grade and why, the flags, CoinGecko's median, the price basis, and that funding can flip. */
export function MarketRisk({ row }: { row: SpotRow }) {
  const { lasting, basis } = row.checks;
  return (
    <section aria-labelledby="market-risk-title" className={CARD}>
      <h2 id="market-risk-title" className="border-b px-5 py-3 font-semibold max-sm:px-4">
        Risk
      </h2>
      <div className="flex flex-col gap-4 p-5 text-sm max-sm:p-4">
        <div className="flex flex-col items-start gap-1.5">
          <GradeBadge state={row} labels="risk" issues={carryRiskIssues(row)} />
          {row.summary && <p className="text-pretty text-muted-foreground">{row.summary}</p>}
        </div>

        {row.flags.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {row.flags.map((f) => (
              <li key={f} className="flex gap-2">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
                {flagText(row, f)}
              </li>
            ))}
          </ul>
        )}

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Fact label="CoinGecko median funding" source={lasting ? `${lastingLabel(row.lasting)} · across ${formatInteger(lasting.venues)} venues` : "CoinGecko"} missing="Fewer than 3 ranked venues list this market.">
            {lasting ? `${formatPercent(lasting.medianApr)} APR` : null}
          </Fact>
          <Fact label="Price basis (perp vs spot)" source={basis ? basisText(basis) : "CoinGecko"} missing="CoinGecko has no spot price to compare.">
            {basis ? formatPercent(basis.basis, { signed: true, decimals: 2 }) : null}
          </Fact>
          <Fact label="Funding now" source="Phoenix, this hour">
            {formatPercent(row.apr)} APR
          </Fact>
        </dl>

        <RiskLine />
        <p className="text-[13px] text-muted-foreground">
          The short can be liquidated if the price rises far enough. The ticket shows the liquidation price at your leverage.
        </p>
      </div>
    </section>
  );
}
