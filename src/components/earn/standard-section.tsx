"use client";

import { cn } from "cn";

import { capitalPerThousand, liquidationRiseAt, needsReview, PER_USD, standardMax } from "@/components/earn/figures";
import { SectionHeading } from "@/components/earn/section-heading";
import { GradeBadge } from "@/components/grade-badge";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { hedgeCheckList } from "@/components/scanner/check-list";
import { CheckPills } from "@/components/scanner/check-pills";
import { LastingTag } from "@/components/scanner/lasting-tag";
import { CoinCell, EmptyResults, TD, TH, TradeLink } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
import { hedgeChecks } from "@/lib/hedge-checks";
import { formatDays, formatInteger, formatLeverage, formatPercent, formatUsd, rowReturn } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE, LEVERAGE_OPTIONS } from "@/lib/venues";

/** Id of a standard row's table row, for "Switch to Standard". */
export const standardRowId = (key: string) => `standard-${key}`;

/** The Standard hedge: USDC backs the short, any Phoenix market, 1×–5×. */
export function StandardSection({
  rows,
  shown,
  empty,
  holdDays,
  amountUsd,
  amountValid,
  leverages,
  onLeverage,
  highlight,
  activation,
  onHedge,
  filters,
  watched,
  onStar,
}: {
  rows: SpotRow[];
  /** Filtered and ordered. */
  shown: SpotRow[];
  /** Message when nothing is shown. */
  empty: string;
  holdDays: number;
  amountUsd: number;
  amountValid: boolean;
  /** Chosen leverage per row key; 1× when unset. */
  leverages: Record<string, number>;
  onLeverage: (key: string, leverage: number) => void;
  /** The row just switched to from an Efficient card. */
  highlight: string | null;
  activation: Activation;
  onHedge: (row: SpotRow, leverage: number, review: boolean) => void;
  filters: React.ReactNode;
  /** Watchlisted asset keys. */
  watched: readonly string[];
  onStar: (assetKey: string) => void;
}) {
  return (
    <section aria-labelledby="standard-title" className="flex scroll-mt-20 flex-col gap-3" id="standard">
      <SectionHeading
        id="standard-title"
        title="Standard hedge"
        pills={["Any Phoenix market", "USDC margin"]}
        text="The coin stays in your wallet and USDC backs the short. About $2,000 per $1,000 hedged."
      >
        <p className="text-sm text-muted-foreground">
          Want less capital? The Efficient hedge uses about $1,200 per $1,000 without the liquidation risk of 5×.
        </p>
      </SectionHeading>
      {filters}
      <p role="status" className="text-[13px] text-muted-foreground">
        {formatInteger(shown.length)} of {formatInteger(rows.length)} hedges shown
      </p>
      {shown.length === 0 ? (
        <EmptyResults>{empty}</EmptyResults>
      ) : (
        <div role="region" aria-label="Standard hedges" tabIndex={0} className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm">
          <table className="table-cards w-full min-w-[1240px] border-collapse text-[15px]">
            <caption className="sr-only">
              Standard hedges: buy on Jupiter, short on Phoenix with USDC margin. Graded markets first, best return on capital at 1× over a{" "}
              {formatInteger(holdDays)}-day hold first.
            </caption>
            <thead>
              <tr className="border-b text-sm">
                <th scope="col" className={cn(TH, "px-4")}>
                  Coin
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Return on capital
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Funding APR
                </th>
                <th scope="col" className={TH}>
                  Leverage
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Fees paid back in
                </th>
                <th scope="col" className={TH}>
                  Checks
                </th>
                <th scope="col" className={TH}>
                  Risk
                </th>
                <th scope="col" className={cn(TH, "px-4 text-right")}>
                  Hedge
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <StandardRow
                  key={r.key}
                  row={r}
                  holdDays={holdDays}
                  amountUsd={amountUsd}
                  amountValid={amountValid}
                  leverage={leverages[r.key] ?? DEFAULT_LEVERAGE}
                  onLeverage={(l) => onLeverage(r.key, l)}
                  highlighted={highlight === r.key}
                  activation={activation}
                  onHedge={onHedge}
                  starred={watched.includes(r.asset.key)}
                  onStar={() => onStar(r.asset.key)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function StandardRow({
  row: r,
  holdDays,
  amountUsd,
  amountValid,
  leverage: chosen,
  onLeverage,
  highlighted,
  activation,
  onHedge,
  starred,
  onStar,
}: {
  row: SpotRow;
  holdDays: number;
  amountUsd: number;
  amountValid: boolean;
  leverage: number;
  onLeverage: (leverage: number) => void;
  highlighted: boolean;
  activation: Activation;
  onHedge: (row: SpotRow, leverage: number, review: boolean) => void;
  starred: boolean;
  onStar: () => void;
}) {
  // The CoinGecko checks for the size entered; without inputs, the $1,000 ones the row came with.
  const checks = r.checkInputs
    ? hedgeChecks({ ...r.checkInputs, apr: r.apr, hourlyRate: r.hourlyRate, amountUsd, tokenised: r.asset.kind === "rwa" })
    : r.checks;
  const lines = hedgeCheckList(checks, { tokenised: r.asset.kind === "rwa" });
  const max = standardMax(r, amountUsd);
  // A size the market's limit no longer allows brings the choice down to it.
  const leverage = Math.min(chosen, Math.max(DEFAULT_LEVERAGE, Math.floor(max)));
  const roc = rowReturn(r, holdDays, leverage).returnOnCapital;
  const rise = leverage > DEFAULT_LEVERAGE ? liquidationRiseAt(r, leverage) : null;
  const review = needsReview(r);
  const blocked = LEVERAGE_OPTIONS.some((l) => l > max);
  return (
    <tr id={standardRowId(r.key)} tabIndex={-1} className={cn("scroll-mt-24 border-t outline-none", highlighted && "bg-muted")}>
      <td className="row-full px-4 py-3.5">
        <CoinCell image={r.asset.image} symbol={r.asset.symbol} flags={r.flags} starred={starred} onStar={onStar} />
      </td>
      <td data-label="Return on capital" className={cn(TD, "text-right max-sm:text-left")}>
        <span className={cn("font-mono text-lg font-semibold", roc !== null && roc > 0 && "text-positive")}>
          {roc === null ? "—" : formatPercent(roc, { signed: true })}
        </span>
        <span className="mt-0.5 block text-xs whitespace-nowrap text-muted-foreground">on capital · {formatInteger(holdDays)}-day hold</span>
      </td>
      <td data-label="Funding APR" className={cn(TD, "text-right max-sm:text-left")}>
        <span className="font-mono">{formatPercent(r.apr, { signed: true })}</span>
        {checks.lasting && (
          <span className="mt-0.5 block">
            <LastingTag lasting={checks.lasting} />
          </span>
        )}
      </td>
      <td data-label="Leverage" className={TD}>
        <Segmented
          label={`Leverage for ${r.asset.symbol}`}
          value={String(leverage)}
          options={LEVERAGE_OPTIONS.map((l) => ({ value: String(l), label: formatLeverage(l), disabled: l > max }))}
          onChange={(v) => onLeverage(Number(v))}
          itemClassName="px-2"
        />
        <span className="mt-1 block text-xs text-muted-foreground">
          <span className="font-mono text-foreground">{formatUsd(capitalPerThousand(r, leverage))}</span> per {formatUsd(PER_USD)}
          {rise !== null && (
            <>
              {" "}
              · <span className="font-mono text-foreground">{formatPercent(rise, { decimals: 0 })}</span> price rise away
            </>
          )}
        </span>
        {blocked && (
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {r.leverageLimits
              ? `Phoenix allows up to ${formatLeverage(Math.floor(max))} on ${r.asset.symbol} at this size.`
              : "Phoenix's leverage limits aren't available right now."}
          </span>
        )}
      </td>
      <td data-label="Fees paid back in" className={cn(TD, "text-right max-sm:text-left")}>
        {r.breakEvenDays === null ? <span aria-label="No figure">—</span> : formatDays(r.breakEvenDays)}
      </td>
      <td data-label="Checks" className={TD}>
        <CheckPills lines={lines} className="max-w-[260px] max-sm:max-w-none" />
      </td>
      <td data-label="Risk" className={TD}>
        <GradeBadge state={r} />
      </td>
      <td className="row-full row-action px-4 py-3.5 text-right">
        <div className="flex flex-wrap items-center justify-end gap-2 max-sm:[&>*]:flex-1">
          {ONE_CLICK_READY && (
            <HedgeButton
              symbol={r.asset.symbol}
              activation={activation}
              disabled={!amountValid}
              label={review ? "Review" : "Hedge"}
              onHedge={() => onHedge(r, leverage, review)}
            />
          )}
          <TradeLink href={r.marketUrl} srText={`short ${r.asset.symbol} on Phoenix`}>
            Trade
          </TradeLink>
        </div>
      </td>
    </tr>
  );
}
