"use client";

import { Fragment } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";

import { checkLinesFor, checksFor, costAt } from "@/components/earn/figures";
import { ChecksCell, InfoTip } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import { CoinLogo, ROW, TABLE, TD, TH, Tag, TwoLine } from "@/components/market-table";
import { NavLink } from "@/components/nav-link";
import { FOCUS } from "@/components/scan/controls";
import { CARRY_SORT_OPTIONS, carryRiskIssues, fundingBasisText, nextCarrySort, type CarrySort } from "@/components/scan/figures";
import { detailsId, SortButton, STICKY_ACTION } from "@/components/scan/route-parts";
import { CHECK_STATE_WORD } from "@/components/scanner/check-list";
import { StarButton } from "@/components/scanner/parts";
import { buttonVariants } from "@/components/ui/button";
import {
  breakEvenLabel,
  DEFAULT_SIZE_USD,
  EXAMPLE_HOLD_DAYS,
  fundingAprOf,
  holdExample,
  lastingLabel,
  netRocOf,
  rowEstimates,
  type CarrySortKey,
} from "@/lib/earn-view";
import { formatCompactUsd, formatInteger, formatPercent, formatUsd, formatUsdFine } from "@/lib/math";
import { earnHref } from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";

export const FUNDING_APR_TIP =
  "Yearly funding the short earns on its size, from the 7-day average of Phoenix's hourly rate (or the current rate if there's no history). It's before fees. It isn't your return, because the hedge also holds the spot.";
export const NET_ROC_TIP = `Estimated yearly return on capital (the spot plus USDC margin at 1×) after round-trip fees. It's based on a ${formatInteger(EXAMPLE_HOLD_DAYS)}-day example hold at the 7-day average funding. It's only an example and isn't guaranteed. You don't have to hold for ${formatInteger(EXAMPLE_HOLD_DAYS)} days.`;
const ROC_SUB = "after fees";
const RISK_TIP =
  "FundFlow rates risk from funding history, liquidity and the CoinGecko checks, and lists any current warnings. Lower risk means fewer warning signs. It never means no risk.";

const toneOf = (v: number | null) => (v === null ? undefined : v > 0 ? ("text-positive" as const) : v < 0 ? ("text-destructive" as const) : undefined);
const percentOrDash = (v: number | null) => (v === null ? "—" : formatPercent(v, { signed: v < 0 }));

type SortableKey = Exclude<CarrySortKey, "recommended">;

export type CarryTableProps = {
  rows: readonly SpotRow[];
  sort: CarrySort;
  onSort: (sort: CarrySort) => void;
  /** Expanded row keys. */
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  watched: readonly string[];
  onStar: (assetKey: string) => void;
};

function SortHeader({ label, col, sort, onSort, tip, align = "left" }: { label: string; col: SortableKey; sort: CarrySort; onSort: (s: CarrySort) => void; tip?: string; align?: "left" | "right" }) {
  const active = sort.key === col;
  const dir = active ? sort.dir : CARRY_SORT_OPTIONS.find((o) => o.key === col)!.dir;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
      className={cn(TH, "max-xl:whitespace-normal", align === "right" && "text-right")}
    >
      <span className={cn("inline-flex items-center gap-1", align === "right" && "flex-row-reverse")}>
        {tip && <InfoTip label={`About ${label}`}>{tip}</InfoTip>}
        <SortButton label={label} active={active} dir={dir} onClick={() => onSort(nextCarrySort(sort, col))} />
      </span>
    </th>
  );
}

/** Logo, symbol, category and name; warnings show in the Risk column. */
function MarketName({ row }: { row: SpotRow }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <CoinLogo logo={row.asset.image} symbol={row.asset.symbol} />
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="font-medium whitespace-nowrap">{row.asset.symbol}</span>
          <Tag>{row.category}</Tag>
        </span>
        <span className="truncate text-xs text-muted-foreground">{row.asset.name}</span>
      </span>
    </span>
  );
}

/** Purple "Earn" when the example hold pays after fees; otherwise a neutral "Details" to the same page. */
function EarnButton({ row, roc, className }: { row: SpotRow; roc: number | null; className?: string }) {
  const pays = roc !== null && roc > 0;
  return (
    <NavLink href={earnHref(row.asset.symbol)} className={cn(buttonVariants({ variant: pays ? "default" : "outline" }), "min-w-20", className)}>
      {pays ? "Earn" : "Details"}
      <span className="sr-only">
        {" "}
        {pays ? "with" : "for"} {row.asset.symbol}
      </span>
    </NavLink>
  );
}

function Fact({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/** A market's details: the CoinGecko checks, liquidity, volume, round-trip cost and the example hold. */
function CarryDetails({ row }: { row: SpotRow }) {
  const lines = checkLinesFor(row, checksFor(row, DEFAULT_SIZE_USD));
  const cost = costAt(row, DEFAULT_SIZE_USD);
  const size = formatUsd(DEFAULT_SIZE_USD);
  const example = holdExample({ ...rowEstimates(row, DEFAULT_SIZE_USD, EXAMPLE_HOLD_DAYS), holdDays: EXAMPLE_HOLD_DAYS, breakEvenDays: row.breakEvenDays });
  return (
    <div className="flex flex-col gap-4 text-sm">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Fact label="Funding APR now" hint="Current Phoenix rate">
          <span className={toneOf(row.apr)}>{formatPercent(row.apr, { signed: true })}</span>
        </Fact>
        <Fact label="Round-trip cost" hint={`On ${size} per leg`}>
          {formatUsdFine(cost.costUsd)}
        </Fact>
        <Fact label="Spot liquidity" hint="Top Solana pools, CoinGecko">
          {row.spotLiquidityUsd === null ? "—" : formatCompactUsd(row.spotLiquidityUsd)}
        </Fact>
        <Fact label="Open interest" hint="Phoenix">
          {formatCompactUsd(row.openInterestUsd)}
        </Fact>
        <Fact label="24h volume" hint="Phoenix">
          {formatCompactUsd(row.volume24hUsd)}
        </Fact>
      </dl>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section aria-label={`Checks for ${row.asset.symbol}`} className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium text-muted-foreground">CoinGecko checks on {size}</h4>
          <ul className="flex flex-col gap-1 text-[13px]">
            {lines.map((l) => (
              <li key={l.key}>
                <span className={cn("font-medium", l.state === "warn" && "text-warning")}>
                  {l.label}: {CHECK_STATE_WORD[l.state]}.
                </span>{" "}
                <span className="text-muted-foreground">{l.detail}</span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-label={`Risk for ${row.asset.symbol}`} className="flex flex-col gap-1.5 text-[13px]">
          <h4 className="text-xs font-medium text-muted-foreground">Risk</h4>
          <p>
            <GradeBadge state={row} labels="risk" issues={carryRiskIssues(row)} />{" "}
            <span className="text-muted-foreground">· Will it last: {lastingLabel(row.lasting)}</span>
          </p>
          <p className="text-muted-foreground">{row.summary}</p>
          <p className="text-muted-foreground">
            {example} on {size} per leg. This is only an example. It doesn&apos;t predict future funding.
          </p>
        </section>
      </div>
    </div>
  );
}

/** The expand/collapse chevron of a desktop row. */
function DetailsButton({ symbol, open, controls, onToggle }: { symbol: string; open: boolean; controls: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      title={open ? "Show less" : "Show more"}
      className={cn("inline-flex size-9 items-center justify-center rounded-md border border-input hover:bg-muted", open && "bg-muted", FOCUS)}
    >
      <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform duration-200", open && "rotate-180")} />
      <span className="sr-only">Show more for {symbol}</span>
    </button>
  );
}

/**
 * Cash & carry's markets: Market, Funding APR, Est. Net ROC, Break-even,
 * Risk and Earn; rows expand to their details. On phones, expandable cards.
 */
export function CarryTable({ rows, sort, onSort, expanded, onToggle, watched, onStar }: CarryTableProps) {
  const sortLabel = CARRY_SORT_OPTIONS.find((o) => o.key === sort.key)?.label ?? sort.key;
  return (
    <>
      <div className="relative overflow-x-auto rounded-md border bg-card shadow-sm max-md:hidden">
        <table className={TABLE}>
          <caption className="sr-only">Cash &amp; carry markets, sorted by {sortLabel}.</caption>
          <thead>
            <tr>
              <SortHeader label="Market" col="asset" sort={sort} onSort={onSort} />
              <SortHeader label="Funding APR" col="apr" sort={sort} onSort={onSort} tip={FUNDING_APR_TIP} align="right" />
              <SortHeader label="Est. Net ROC" col="roc" sort={sort} onSort={onSort} tip={NET_ROC_TIP} align="right" />
              <SortHeader label="Break-even" col="breakEven" sort={sort} onSort={onSort} align="right" />
              <SortHeader label="Risk" col="risk" sort={sort} onSort={onSort} tip={RISK_TIP} />
              <th scope="col" className={cn(TH, STICKY_ACTION, "text-right")}>
                Action
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const open = expanded.has(r.key);
              const id = detailsId("cd", r.key);
              const roc = netRocOf(r);
              const apr = fundingAprOf(r);
              return (
                <Fragment key={r.key}>
                  <tr className={cn(ROW, open && "bg-muted/50")}>
                    <td className={cn(TD, "max-w-[300px] max-xl:max-w-56")}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <StarButton starred={watched.includes(r.asset.key)} symbol={r.asset.symbol} onToggle={() => onStar(r.asset.key)} />
                        <MarketName row={r} />
                      </span>
                    </td>
                    <td className={cn(TD, "text-right whitespace-nowrap")}>
                      <TwoLine main={formatPercent(apr)} tone={apr < 0 ? "text-destructive" : undefined} sub={fundingBasisText(r)} />
                    </td>
                    <td className={cn(TD, "text-right whitespace-nowrap")}>
                      <TwoLine
                        main={percentOrDash(roc)}
                        tone={toneOf(roc)}
                        sub={ROC_SUB}
                        className="[&>span:first-child]:text-base [&>span:first-child]:font-semibold"
                      />
                    </td>
                    <td className={cn(TD, "text-right whitespace-nowrap tabular-nums")}>{breakEvenLabel(r)}</td>
                    <td className={cn(TD, "max-w-72 min-w-48 text-pretty xl:min-w-60")}>
                      <span className="flex flex-col items-start gap-0.5">
                        <GradeBadge state={r} labels="risk" issues={carryRiskIssues(r)} />
                        <span className="text-xs text-muted-foreground">
                          Checks <ChecksCell lines={checkLinesFor(r, checksFor(r, DEFAULT_SIZE_USD))} />
                        </span>
                      </span>
                    </td>
                    <td className={cn(TD, STICKY_ACTION, "text-right whitespace-nowrap")}>
                      <span className="inline-flex items-center gap-2">
                        <EarnButton row={r} roc={roc} />
                        <DetailsButton symbol={r.asset.symbol} open={open} controls={id} onToggle={() => onToggle(r.key)} />
                      </span>
                    </td>
                  </tr>
                  {open && (
                    <tr id={id} className="border-t">
                      <td colSpan={6} className="px-4 py-4">
                        <div className="animate-in duration-200 fade-in slide-in-from-top-1">
                          <CarryDetails row={r} />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul aria-label="Cash & carry markets" className="flex flex-col gap-2 md:hidden">
        {rows.map((r) => {
          const open = expanded.has(r.key);
          const id = detailsId("cm", r.key);
          const roc = netRocOf(r);
          const apr = fundingAprOf(r);
          return (
            <li key={r.key} className={cn("rounded-lg border bg-card shadow-sm transition-colors duration-200", open && "border-input")}>
              <div className="flex items-start gap-1 p-2 pl-2.5">
                <span className="pt-2">
                  <StarButton starred={watched.includes(r.asset.key)} symbol={r.asset.symbol} onToggle={() => onStar(r.asset.key)} />
                </span>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={id}
                  onClick={() => onToggle(r.key)}
                  className={cn("flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md p-1.5 text-left", FOCUS)}
                >
                  <span className="min-w-0 flex-1">
                    <MarketName row={r} />
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                    <span className={cn("text-base font-semibold tabular-nums", toneOf(roc))}>
                      {percentOrDash(roc)}
                      <span className="sr-only"> estimated net return on capital</span>
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      Funding <span className={apr < 0 ? "text-destructive" : undefined}>{formatPercent(apr)}</span>
                    </span>
                  </span>
                  <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
                </button>
              </div>
              {open && (
                <div id={id} className="flex flex-col gap-4 border-t p-3 animate-in duration-200 fade-in slide-in-from-top-1">
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    <Fact label="Funding APR" hint={fundingBasisText(r)}>
                      {formatPercent(apr)}
                    </Fact>
                    <Fact label="Est. Net ROC" hint={ROC_SUB}>
                      <span className={toneOf(roc)}>{percentOrDash(roc)}</span>
                    </Fact>
                    <Fact label="Break-even">{breakEvenLabel(r)}</Fact>
                    <Fact label="Risk">
                      <GradeBadge state={r} labels="risk" issues={carryRiskIssues(r)} />
                    </Fact>
                  </dl>
                  <CarryDetails row={r} />
                  <EarnButton row={r} roc={roc} className="h-11 w-full" />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
