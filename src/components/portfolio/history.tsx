"use client";

import { useState } from "react";
import { cn } from "cn";

import { CoinLogo, ROW, TABLE, TD, TH } from "@/components/market-table";
import { BOX, pairLinks } from "@/components/portfolio/parts";
import { Segmented } from "@/components/scanner/segmented";
import { solscanTransactionUrl } from "@/lib/hedge-flow";
import { chartSegments, equityChange, formatDateTime, formatInteger, formatPercent, formatTokenUsd, formatUsd, formatUsdFine, hoursRecorded, valueUsd } from "@/lib/math";
import type { HistoryRow } from "@/lib/portfolio";
import type { PortfolioPayload, WithLogo } from "@/lib/portfolio-data";

const RANGES = [
  { value: "1D", label: "1D", seconds: 86_400, since: "today" },
  { value: "1W", label: "1W", seconds: 7 * 86_400, since: "this week" },
  { value: "All", label: "All", seconds: Infinity, since: "since you started" },
] as const;
type Range = (typeof RANGES)[number]["value"];

export function Equity({ view }: { view: PortfolioPayload }) {
  const [range, setRange] = useState<Range>("All");
  const spec = RANGES.find((r) => r.value === range)!;
  const points = view.series.filter((p) => view.asOf - p.takenAt <= spec.seconds);
  const first = points[0];
  const last = points.at(-1);
  const change = first && last && points.length > 1 ? equityChange(first.equityUsd, last.equityUsd) : null;
  const segments = points.length > 1 ? chartSegments(points) : null;
  const coverage = hoursRecorded(points.map((p) => p.takenAt));
  const coverageText = `${formatInteger(coverage.recorded)} of ${formatInteger(coverage.total)} hours recorded`;
  return (
    <section aria-labelledby="pf-equity" className={cn(BOX, "flex flex-col gap-3 p-6 max-sm:p-5")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="pf-equity" className="text-sm font-medium text-muted-foreground">
            Equity
          </h2>
          <p className="mt-1 text-[30px] font-semibold tabular-nums">{view.equityUsd === null ? "—" : formatUsd(view.equityUsd)}</p>
          <p
            className={cn(
              "mt-0.5 text-sm font-medium",
              change === null ? "text-muted-foreground" : change.usd > 0 ? "text-positive" : change.usd < 0 ? "text-destructive" : "text-muted-foreground"
            )}
          >
            {change === null || !first
              ? "Chart starts at the next hourly snapshot"
              : `${formatUsdFine(change.usd, { signed: true })}${change.fraction === null ? "" : ` (${formatPercent(change.fraction, { signed: true, decimals: 2 })})`} ${spec.since}`}
          </p>
        </div>
        <Segmented label="Chart range" value={range} options={RANGES} onChange={setRange} />
      </div>
      {segments && first && last && (
        <>
          <svg
            viewBox="0 0 600 160"
            preserveAspectRatio="none"
            width="100%"
            height="160"
            role="img"
            aria-label={`Equity from ${formatUsd(first.equityUsd)} to ${formatUsd(last.equityUsd)}, ${spec.since}; ${coverageText}`}
            className="block"
          >
            {segments.map((s) => (
              <g key={s.line}>
                <path d={s.area} className="fill-muted stroke-none" />
                <path d={s.line} className="fill-none stroke-foreground" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                {s.dot && <circle cx={s.dot[0]} cy={s.dot[1]} r={3} className="fill-foreground" vectorEffect="non-scaling-stroke" />}
              </g>
            ))}
          </svg>
          <div className="flex justify-between gap-3 text-xs text-muted-foreground">
            <span>{formatDateTime(first.takenAt)}</span>
            {coverage.recorded < coverage.total && <span>{coverageText}; gaps are hours with no snapshot</span>}
            <span>Now</span>
          </div>
        </>
      )}
    </section>
  );
}

const TYPE: Record<HistoryRow["kind"], string> = { opened: "Opened", closed: "Closed", soldBack: "Sold back", funding: "Funding" };

function detail(row: HistoryRow): string {
  if (row.kind === "funding") return `${row.symbol}-PERP ${row.side} on Phoenix`;
  const perp = `${row.symbol}-PERP`;
  if (row.kind === "opened") {
    const spot = `Bought ${formatTokenUsd(row.spotUnits, row.spotToken, row.amountUsd)} on Jupiter`;
    if (!row.shortSignature) return `${spot}, no short yet · fees ${formatUsdFine(row.feesUsd)}`;
    const short = formatTokenUsd(row.shortSize, perp, valueUsd(row.shortSize, row.priceUsd));
    return `${spot}, shorted ${short} on Phoenix at ${formatUsd(row.priceUsd)} · fees ${formatUsdFine(row.feesUsd)}`;
  }
  if (row.kind === "soldBack") return `Sold ${formatTokenUsd(row.spotUnits, row.spotToken, row.amountUsd)} back to USDC on Jupiter · fees ${formatUsdFine(row.feesUsd)}`;
  const funding = row.fundingUsd === null ? "" : ` · funding ${formatUsdFine(row.fundingUsd, { signed: true })}`;
  const back = `bought back ${formatTokenUsd(row.shortSize, perp, valueUsd(row.shortSize, row.priceUsd))} at ${formatUsd(row.priceUsd)}${funding}`;
  // The spot leg at the buy-back's price: the close's USDC also includes the withdrawn margin.
  const spot = formatTokenUsd(row.spotUnits, row.spotToken, valueUsd(row.spotUnits, row.priceUsd));
  if (!row.spotSignature) return `Closed the short: ${back}; ${spot} not sold · fees ${formatUsdFine(row.feesUsd)}`;
  return `Sold ${spot} on Jupiter, ${back} · fees ${formatUsdFine(row.feesUsd)}`;
}

/** A history row's transactions on Solscan, in the order they were signed. */
function rowLinks(row: Exclude<HistoryRow, { kind: "funding" }>): { signature: string; label: string }[] {
  if (row.kind === "opened") return pairLinks({ signature: row.signature, label: "Buy" }, row.shortSignature ? { signature: row.shortSignature, label: "Short" } : null, "Transaction");
  if (row.kind === "closed") return pairLinks({ signature: row.signature, label: "Short" }, row.spotSignature ? { signature: row.spotSignature, label: "Sell" } : null, "Transaction");
  return [{ signature: row.signature, label: "Sell" }];
}

export function History({ rows }: { rows: WithLogo<HistoryRow>[] }) {
  if (rows.length === 0) {
    return <p className={cn(BOX, "p-6 text-muted-foreground")}>No history yet. Your trades and funding payments show here.</p>;
  }
  return (
    <div role="region" aria-label="History table, scrolls sideways" tabIndex={0} className={cn(BOX, "relative overflow-x-auto")}>
      <table className={cn(TABLE, "min-w-[760px]")}>
        <caption className="sr-only">Trades and funding payments, newest first.</caption>
        <thead>
          <tr>
            <th scope="col" className={TH}>
              Time
            </th>
            <th scope="col" className={TH}>
              Type
            </th>
            <th scope="col" className={TH}>
              Details
            </th>
            <th scope="col" className={cn(TH, "text-right")}>
              Amount
            </th>
            <th scope="col" className={TH}>
              Sent from
            </th>
            <th scope="col" className={cn(TH, "text-right")}>
              Transaction
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.kind}-${row.signature ?? row.time}-${row.symbol}`} className={ROW}>
              <td data-label="Time" className={cn(TD, "whitespace-nowrap text-muted-foreground")}>
                {formatDateTime(row.time)}
              </td>
              <td data-label="Type" className={cn(TD, "font-medium whitespace-nowrap")}>
                {TYPE[row.kind]}
              </td>
              <td data-label="Details" className={cn(TD, "row-full")}>
                <span className="flex items-center gap-2">
                  <CoinLogo logo={row.logoUrl} symbol={row.symbol} size={20} />
                  {detail(row)}
                </span>
              </td>
              <td
                data-label="Amount"
                className={cn(
                  TD,
                  "text-right whitespace-nowrap tabular-nums",
                  row.kind === "funding" && (row.amountUsd >= 0 ? "text-positive" : "text-destructive")
                )}
              >
                {row.kind === "funding" ? formatUsdFine(row.amountUsd, { signed: true }) : formatUsd(row.amountUsd)}
              </td>
              <td data-label="Sent from" className={cn(TD, "whitespace-nowrap", row.source === "FundFlow" ? "font-medium" : "text-muted-foreground")}>
                {row.source}
              </td>
              <td className={cn(TD, "row-full text-right whitespace-nowrap")}>
                {row.kind !== "funding" ? (
                  <span className="inline-flex flex-wrap justify-end gap-x-3">
                    {rowLinks(row).map(({ signature, label }) => (
                      <a
                        key={signature}
                        href={solscanTransactionUrl(signature)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-11 items-center text-[13px] underline-offset-4 hover:underline sm:min-h-0"
                      >
                        {label}
                        <span className="sr-only">
                          {" "}
                          on Solscan: {TYPE[row.kind]} {row.symbol}, {formatDateTime(row.time)} (opens in a new tab)
                        </span>
                        <span aria-hidden="true">&nbsp;↗</span>
                      </a>
                    ))}
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">No FundFlow transaction</span>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
