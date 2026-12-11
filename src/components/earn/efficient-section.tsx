"use client";

import { useId, useState } from "react";
import Link from "next/link";

import {
  capitalPerThousand,
  efficientMax,
  liquidationRiseAt,
  listWords,
  noTopUp,
  PER_USD,
} from "@/components/earn/figures";
import { SectionHeading } from "@/components/earn/section-heading";
import { GradeBadge } from "@/components/grade-badge";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import { hedgeCheckList } from "@/components/scanner/check-list";
import { CheckPills } from "@/components/scanner/check-pills";
import { EmptyResults } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { MAX_MARGIN_PEG_GAP } from "@/lib/efficient-option";
import { hedgeChecks } from "@/lib/hedge-checks";
import { formatBps, formatDays, formatInteger, formatLeverage, formatPercent, formatUsd, rowReturn } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE, LEVERAGE_OPTIONS } from "@/lib/venues";

/** A row paying after fees at the hold, at 1×, with its return. */
export type PayingRow = { row: SpotRow; returnOnCapital: number };

export type EfficientSectionProps = {
  /** Paying rows, best first. */
  paying: PayingRow[];
  /** Rows that don't pay after fees at this hold. */
  notPaying: SpotRow[];
  holdDays: number;
  amountUsd: number;
  amountValid: boolean;
  activation: Activation;
  onHedge: (row: SpotRow, leverage: number) => void;
  onSwitchToStandard: (row: SpotRow, leverage: number) => void;
};

/** The Efficient hedge: the coin bought is the short's margin. */
export function EfficientSection({ paying, notPaying, holdDays, ...card }: EfficientSectionProps) {
  const names = notPaying.map((r) => `${r.marginOption?.perpSymbol ?? r.asset.symbol} (${r.margin})`);
  return (
    <section aria-labelledby="efficient-title" className="flex flex-col gap-3">
      <SectionHeading
        id="efficient-title"
        title="Efficient hedge"
        pills={["Less capital", "SOL · BTC · ETH · HYPE"]}
        text="The coin you buy becomes the margin for the short. About $1,200 per $1,000 hedged, and staked SOL earns staking too."
      />
      {paying.length === 0 ? (
        <EmptyResults>No Efficient hedge pays after fees over a {formatInteger(holdDays)}-day hold right now.</EmptyResults>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {paying.map((p, i) => (
            <li key={p.row.key} className="flex">
              <EfficientCard row={p.row} returnOnCapital={p.returnOnCapital} best={i === 0} holdDays={holdDays} {...card} />
            </li>
          ))}
        </ul>
      )}
      {names.length > 0 && (
        <p className="rounded-[14px] border border-dashed border-input px-4 py-3 text-sm text-muted-foreground">
          {listWords(names)} {names.length === 1 ? "doesn't" : "don't"} pay after fees right now.{" "}
          <Link href="/scan" className="font-medium text-foreground underline underline-offset-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
            See them on Scan →
          </Link>
        </p>
      )}
    </section>
  );
}

type Choice = "1" | "max" | "2" | "3" | "4" | "5";

function EfficientCard({
  row,
  returnOnCapital: oneXReturn,
  best,
  holdDays,
  amountUsd,
  amountValid,
  activation,
  onHedge,
  onSwitchToStandard,
}: Omit<EfficientSectionProps, "paying" | "notPaying"> & { row: SpotRow; returnOnCapital: number; best: boolean }) {
  const ids = useId();
  const [choice, setChoice] = useState<Choice>("1");
  const [details, setDetails] = useState(false);
  const option = row.marginOption;
  const max = efficientMax(row);
  const above = choice !== "1" && choice !== "max" ? Number(choice) : null;
  // Above the token's max the figures stay at the max; the hedge itself only opens as Standard.
  const leverage = choice === "1" ? DEFAULT_LEVERAGE : max;
  const ret = rowReturn(row, holdDays, leverage);
  const roc = leverage === DEFAULT_LEVERAGE ? oneXReturn : ret.returnOnCapital;
  const rise = liquidationRiseAt(row, leverage);
  const coin = row.asset.symbol;
  const checks = row.checkInputs
    ? hedgeChecks({
        ...row.checkInputs,
        apr: row.apr,
        hourlyRate: row.hourlyRate,
        amountUsd,
        tokenised: false,
        marginPeg: option?.peg ? { symbol: option.token, limit: MAX_MARGIN_PEG_GAP, ...option.peg } : null,
      })
    : row.checks;
  const lines = hedgeCheckList(checks, { tokenised: false, margin: row.margin });
  const choices = [
    { value: "1", label: formatLeverage(DEFAULT_LEVERAGE) },
    { value: "max", label: `Max ≈${formatLeverage(max)}` },
    ...LEVERAGE_OPTIONS.filter((l) => l > 1).map((l) => ({ value: String(l) as Choice, label: formatLeverage(l) })),
  ] as const satisfies readonly { value: Choice; label: string }[];

  return (
    <Card variant={best ? "featured" : "default"} size="sm" className="w-full gap-3 px-4" aria-labelledby={`${ids}-name`}>
      <div className="flex flex-wrap items-center gap-2">
        <RemoteLogo src={row.asset.image} size={28} />
        <h3 id={`${ids}-name`} className="mr-auto font-semibold">
          {coin} <span className="font-normal text-muted-foreground">{row.asset.name}</span>
        </h3>
        <Badge variant="secondary" className="text-[13px]">
          {row.margin} margin
          {best && <span className="ml-1 rounded bg-positive-bg px-1 text-positive">best today</span>}
        </Badge>
        <GradeBadge state={row} />
      </div>

      <div>
        <p className="font-mono text-3xl font-semibold text-positive">{roc === null ? "—" : formatPercent(roc, { signed: true })}</p>
        <p className="text-sm text-muted-foreground">on capital · {formatInteger(holdDays)}-day hold</p>
      </div>

      <p className="text-sm">
        Funding <span className="font-mono">{formatPercent(ret.funding)}</span>
        {row.stakingYield === null ? (
          <span className="text-muted-foreground"> · no staking</span>
        ) : (
          <>
            {" "}
            + staking <span className="font-mono">{formatPercent(ret.staking)}</span>{" "}
            <span className="text-muted-foreground">via CoinGecko</span>
          </>
        )}
      </p>
      <p className="text-sm text-muted-foreground">
        <span className="font-mono text-foreground">{formatUsd(capitalPerThousand(row, leverage))}</span> per {formatUsd(PER_USD)} hedged
        {row.breakEvenDays !== null && <> · fees paid back in {formatDays(row.breakEvenDays)}</>}
      </p>

      <div className="flex flex-col gap-1.5">
        <span aria-hidden="true" className="text-[13px] text-muted-foreground">
          Leverage
        </span>
        <Segmented
          label={`Leverage for ${coin} with ${row.margin} margin`}
          value={choice}
          options={choices}
          onChange={setChoice}
          className="flex-wrap"
          itemClassName="px-2"
        />
        {above !== null ? (
          <div role="status" className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
            <p>The Efficient hedge already uses about $1,000–1,200 per $1,000. Higher leverage only works on the Standard hedge.</p>
            <button
              type="button"
              onClick={() => onSwitchToStandard(row, above)}
              className="inline-flex min-h-11 items-center justify-center self-start rounded-lg border border-input bg-card px-3 font-medium hover:bg-background"
            >
              Switch to Standard at {formatLeverage(above)}
            </button>
          </div>
        ) : (
          <>
            {rise !== null && (
              <p className="text-sm">
                Liquidation: <span className="font-mono">{formatPercent(rise, { decimals: 0 })}</span> price rise away
              </p>
            )}
            {noTopUp(row, leverage) && (
              <p className="text-sm text-warning">If {row.margin}&apos;s price feed stalls, the short can be liquidated.</p>
            )}
          </>
        )}
      </div>

      <CheckPills lines={lines} />

      {details && (
        <div id={`${ids}-details`} className="flex flex-col gap-2 border-t pt-3 text-sm">
          <ul className="flex flex-col gap-1">
            {lines.map((l) => (
              <li key={l.key}>
                <b className="font-medium">{l.label}:</b> <span className="text-muted-foreground">{l.detail}</span>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">{row.summary}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted-foreground">Funding APR</dt>
            <dd className="font-mono">{formatPercent(row.apr, { signed: true })}</dd>
            <dt className="text-muted-foreground">Fees to open and close</dt>
            <dd className="font-mono">{formatBps(row.feesBps)}</dd>
            {option && (
              <>
                <dt className="text-muted-foreground">Haircut on {option.token}</dt>
                <dd className="font-mono">{formatBps(option.discountBps)}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Funding over the hold</dt>
            <dd className="font-mono">{formatUsd(ret.fundingUsd * PER_USD)} per {formatUsd(PER_USD)}</dd>
          </dl>
        </div>
      )}

      <div className="mt-auto flex flex-wrap gap-2 [&>*]:flex-1">
        {ONE_CLICK_READY && (
          <HedgeButton
            symbol={coin}
            activation={activation}
            disabled={!amountValid || !option?.buildable || above !== null}
            label={option?.buildable ? `Hedge ${coin}` : "Opens after mainnet test"}
            onHedge={() => onHedge(row, leverage)}
          />
        )}
        <button
          type="button"
          aria-expanded={details}
          aria-controls={`${ids}-details`}
          onClick={() => setDetails((d) => !d)}
          className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-input px-3 font-medium hover:bg-muted max-sm:min-h-11"
        >
          Details
        </button>
      </div>
    </Card>
  );
}
