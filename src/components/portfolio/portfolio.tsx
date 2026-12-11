"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { cn } from "cn";

import { ChevronDown } from "lucide-react";

import { CoinLogo, MarketCell, ROW, TABLE, TD, TH, TwoLine } from "@/components/market-table";
import { DataStatus, PageHeader } from "@/components/page-header";
import { leverageTone } from "@/components/hedge/hedge-choices";
import { CloseDialog, RetryOpenDialog, WithdrawDialog } from "@/components/portfolio/close-dialog";
import { Segmented } from "@/components/scanner/segmented";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { solscanTransactionUrl, unhedgedMessage } from "@/lib/hedge-flow";
import {
  chartSegments,
  formatDateTime,
  formatDecimalDays,
  formatInteger,
  formatLeverage,
  formatMinutes,
  formatPercent,
  formatTokenAmount,
  formatUsd,
  formatUsdFine,
  hoursRecorded,
  sumTokenUnits,
  totalNetPnlUsd,
} from "@/lib/math";
import type { HedgeCard, HistoryRow, UnhedgedSpot } from "@/lib/portfolio";
import type { PortfolioPayload, WithLogo } from "@/lib/portfolio-data";

const REFRESH_MS = 60_000;
/** Two missed refreshes: the figures are no longer live. */
const STALE_AFTER_MS = 2 * REFRESH_MS + 5_000;
const BOX = "rounded-md border";
const TOKEN_DECIMALS_SHOWN = 4;
const RANGES = [
  { value: "1D", label: "1D", seconds: 86_400, since: "today" },
  { value: "1W", label: "1W", seconds: 7 * 86_400, since: "this week" },
  { value: "All", label: "All", seconds: Infinity, since: "since you started" },
] as const;
type Range = (typeof RANGES)[number]["value"];

type Loaded = { wallet: string; view: PortfolioPayload } | { wallet: string; error: string };

/** A dialog Portfolio opens: close a hedge, finish or undo a buy, sell what a close left, or withdraw idle margin. */
type Action =
  | { kind: "close"; symbol: string; held: string }
  | { kind: "retryShort" | "sellBack"; symbol: string; held: string }
  | { kind: "retrySell" | "sell"; symbol: string; held: string }
  | { kind: "withdraw" };

/** Markets whose leftover token the person chose to keep ("Keep it"): stored in this browser only, never on the server. */
const keptKey = (wallet: string) => `fundflow:kept:${wallet}`;
function readKept(wallet: string | null): string[] {
  if (!wallet || typeof window === "undefined") return [];
  try {
    const list: unknown = JSON.parse(window.localStorage.getItem(keptKey(wallet)) ?? "[]");
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}
function writeKept(wallet: string, symbols: string[]): void {
  try {
    window.localStorage.setItem(keptKey(wallet), JSON.stringify(symbols));
  } catch {
    // Private mode: the choice lasts until the page reloads.
  }
}

const heldText = (u: UnhedgedSpot) => `${formatTokenAmount(sumTokenUnits([u.spotUnits], u.spotDecimals), TOKEN_DECIMALS_SHOWN)} ${u.symbol}`;

/** /api/portfolio's answer, or null for anything else (an error body, an error page). */
function asPortfolioPayload(body: unknown): PortfolioPayload | null {
  if (typeof body !== "object" || body === null) return null;
  if (!("cards" in body && Array.isArray(body.cards) && "history" in body && Array.isArray(body.history))) return null;
  if (!("series" in body && Array.isArray(body.series) && "inHedgesUsd" in body && typeof body.inHedgesUsd === "number")) return null;
  if (!("unhedged" in body && Array.isArray(body.unhedged))) return null;
  // Our own route's typed payload (src/lib/portfolio.ts).
  return body as PortfolioPayload;
}

/** The connected wallet's hedges, anything held without a short, equity and history. */
export function Portfolio() {
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  const wallet = publicKey?.toBase58() ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reload, setReload] = useState(0);
  const [action, setAction] = useState<(Action & { session: number; open: boolean }) | null>(null);
  // Rerenders after "Keep it": the kept list lives in localStorage.
  const [keptVersion, setKeptVersion] = useState(0);
  const kept = readKept(wallet);
  const setKept = (symbol: string, on: boolean) => {
    if (!wallet) return;
    writeKept(wallet, on ? [...kept.filter((s) => s !== symbol), symbol] : kept.filter((s) => s !== symbol));
    setKeptVersion(keptVersion + 1);
  };
  const start = (next: Action) => setAction((a) => ({ ...next, session: (a?.session ?? 0) + 1, open: true }));
  const dialog = action && {
    open: action.open,
    onOpenChange: (open: boolean) => setAction((a) => (a ? { ...a, open } : a)),
    onRecorded: () => setReload((n) => n + 1),
  };

  useEffect(() => {
    if (!wallet) return;
    let cancelled = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/portfolio?wallet=${wallet}`);
        const view = asPortfolioPayload(await res.json().catch(() => null));
        if (cancelled) return;
        if (res.ok && view) setLoaded({ wallet, view });
        else setLoaded((prev) => (prev?.wallet === wallet && "view" in prev ? prev : { wallet, error: "Phoenix or Jupiter isn't answering right now." }));
      } catch {
        if (!cancelled) setLoaded((prev) => (prev?.wallet === wallet && "view" in prev ? prev : { wallet, error: "Couldn't reach FundFlow." }));
      }
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [wallet, reload]);

  const current = loaded?.wallet === wallet ? loaded : null;
  const view = current && "view" in current ? current.view : null;
  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader
        title="Portfolio"
        subtitle="Your hedges, what they've earned, and every step you've signed."
        status={wallet && <DataStatus fetchedAt={view ? view.asOf * 1000 : null} staleAfterMs={STALE_AFTER_MS} label="Phoenix perps" />}
      />
      {!wallet ? (
        <div className={cn(BOX, "flex flex-col items-start gap-3 p-6")}>
          <p className="text-muted-foreground">Connect a wallet to see the hedges you opened with FundFlow, their funding and their history.</p>
          <Button className="h-11" onClick={() => setVisible(true)}>
            Connect wallet
          </Button>
        </div>
      ) : !current ? (
        <PortfolioSkeleton />
      ) : "error" in current ? (
        <div role="alert" className={cn(BOX, "flex flex-col items-start gap-3 p-6")}>
          <p>{current.error}</p>
          <Button variant="outline" className="h-11" onClick={() => setReload((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <PortfolioBody
          view={current.view}
          kept={kept}
          onAction={(next) => {
            if (next.kind === "close") setKept(next.symbol, false);
            start(next);
          }}
          onKeep={(symbol) => setKept(symbol, true)}
        />
      )}
      {action && dialog && action.kind === "close" && (
        <CloseDialog key={action.session} {...dialog} symbol={action.symbol} held={action.held} onKept={() => setKept(action.symbol, true)} />
      )}
      {action && dialog && (action.kind === "retrySell" || action.kind === "sell") && (
        <CloseDialog
          key={action.session}
          {...dialog}
          symbol={action.symbol}
          held={action.held}
          start="closeSpot"
          sellLabel={action.kind === "sell" ? "Sell" : "Retry sell"}
          onKept={() => setKept(action.symbol, true)}
        />
      )}
      {action && dialog && (action.kind === "retryShort" || action.kind === "sellBack") && (
        <RetryOpenDialog key={action.session} {...dialog} symbol={action.symbol} held={action.held} start={action.kind === "retryShort" ? "openShort" : "closeSpot"} />
      )}
      {action && dialog && action.kind === "withdraw" && <WithdrawDialog key={action.session} {...dialog} />}
    </div>
  );
}

function PortfolioBody({
  view,
  kept,
  onAction,
  onKeep,
}: {
  view: PortfolioPayload;
  kept: readonly string[];
  onAction: (action: Action) => void;
  onKeep: (symbol: string) => void;
}) {
  const netPnl = totalNetPnlUsd(view.cards.map((c) => c.netPnlUsd));
  return (
    <>
      <dl className="grid grid-cols-4 gap-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        <StatBox
          label="Funding earned"
          value={formatUsdFine(view.fundingEarnedUsd, { signed: true })}
          tone={tone(view.fundingEarnedUsd)}
          sub={
            view.returnOnCapital === null
              ? "Open positions; return shown after a full day"
              : `${formatPercent(view.returnOnCapital)} a year on capital, after fees`
          }
        />
        <StatBox
          label="Open value"
          value={formatUsd(view.inHedgesUsd)}
          sub="Spot cost plus margin put in"
        />
        <StatBox
          label="Margin on Phoenix"
          value={view.idleMarginUsd === null ? <Missing reason="Phoenix didn't report it" /> : formatUsdFine(view.idleMarginUsd)}
          sub={view.idleMarginUsd === null ? "Phoenix didn't report it" : "Free: no open position needs it"}
          action={
            view.idleMarginUsd !== null &&
            view.idleMarginUsd > 0 && (
              <Button variant="outline" size="sm" className="h-8 max-sm:h-11" onClick={() => onAction({ kind: "withdraw" })}>
                Withdraw<span className="sr-only"> the margin no open position needs</span>
              </Button>
            )
          }
        />
        <StatBox
          label="Net P&L"
          value={netPnl === null ? <Missing reason="A price is missing" /> : formatUsdFine(netPnl, { signed: true })}
          tone={netPnl === null ? undefined : tone(netPnl)}
          sub={netPnl === null ? "Waiting for a live price" : "Open positions: both legs plus funding, minus fees"}
        />
      </dl>

      <section aria-labelledby="pf-positions" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="pf-positions" className="text-lg font-semibold">
            Open positions
          </h2>
          <span className="text-sm text-muted-foreground tabular-nums">{formatInteger(view.cards.length)} open</span>
        </div>
        <div className={cn(BOX, "overflow-hidden")}>
          {view.cards.length === 0 ? (
            <p className="p-6 text-muted-foreground">
              Nothing open. Start from{" "}
              <Link href="/earn" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">
                Earn
              </Link>
              .
            </p>
          ) : (
            <PositionsTable
              cards={view.cards}
              onClose={(card) => onAction({ kind: "close", symbol: card.symbol, held: `${formatTokenAmount(card.spot.units, TOKEN_DECIMALS_SHOWN)} ${card.symbol}` })}
            />
          )}
          {view.unhedged.length > 0 && (
            <section aria-labelledby="pf-unhedged" className="border-t">
              <h3 id="pf-unhedged" className="px-4 pt-3 text-sm font-semibold">
                Not hedged
              </h3>
              {view.unhedged.map((u) => (
                <UnhedgedRow key={`${u.symbol}-${u.state}`} spot={u} kept={kept.includes(u.symbol)} onAction={onAction} onKeep={() => onKeep(u.symbol)} />
              ))}
            </section>
          )}
        </div>
        <p className="text-[13px] text-muted-foreground">Totals cover open positions. Funding from closed ones is listed in History.</p>
      </section>

      <section aria-labelledby="pf-history" className="flex flex-col gap-3">
        <h2 id="pf-history" className="text-lg font-semibold">
          History
        </h2>
        <History rows={view.history} />
        <p className="text-[13px] text-muted-foreground">
          FundFlow tags trades it sends for you. Funding payments and trades you place on a venue&apos;s own site show that venue.
        </p>
      </section>

      <Equity view={view} />
    </>
  );
}

const tone = (usd: number) => (usd > 0 ? "text-positive" : usd < 0 ? "text-destructive" : undefined);

function Equity({ view }: { view: PortfolioPayload }) {
  const [range, setRange] = useState<Range>("All");
  const spec = RANGES.find((r) => r.value === range)!;
  const points = view.series.filter((p) => view.asOf - p.takenAt <= spec.seconds);
  const first = points[0];
  const last = points.at(-1);
  const change = first && last && points.length > 1 ? last.equityUsd - first.equityUsd : null;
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
              change === null ? "text-muted-foreground" : change > 0 ? "text-positive" : change < 0 ? "text-destructive" : "text-muted-foreground"
            )}
          >
            {change === null || !first
              ? "Equity history starts with the next hourly snapshot."
              : `${formatUsdFine(change, { signed: true })} (${formatPercent(change / first.equityUsd, { signed: true, decimals: 2 })}) ${spec.since}`}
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
            {coverage.recorded < coverage.total && <span>{coverageText}; gaps are missing snapshots</span>}
            <span>Now</span>
          </div>
        </>
      )}
    </section>
  );
}

function StatBox({
  label,
  value,
  sub,
  tone,
  action,
}: {
  label: string;
  value: React.ReactNode;
  sub: string;
  tone?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className={cn(BOX, "flex flex-col gap-1 p-4")}>
      <dt className="flex min-h-8 items-center justify-between gap-2 text-[13px] text-muted-foreground">
        {label}
        {action}
      </dt>
      <dd className={cn("text-[22px] leading-tight font-semibold tabular-nums", tone)}>{value}</dd>
      <dd className="text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}

/** A figure that can't be shown yet: a dash, with the reason for screen readers. */
function Missing({ reason }: { reason: string }) {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{reason}</span>
    </>
  );
}

const riskLabel = (state: string) => {
  const words = state.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function SolscanLinks({ links, context }: { links: { signature: string; label: string }[]; context: string }) {
  return links.map(({ signature, label }) => (
    <a
      key={signature}
      href={solscanTransactionUrl(signature)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 items-center text-[13px] underline-offset-4 hover:underline"
    >
      {label} on Solscan
      <span className="sr-only">: {context} (opens in a new tab)</span>
      <span aria-hidden="true">&nbsp;↗</span>
    </a>
  ));
}

/** A token FundFlow bought that no short covers, with the way to finish or undo it. */
function UnhedgedRow({
  spot,
  kept,
  onAction,
  onKeep,
}: {
  spot: WithLogo<UnhedgedSpot>;
  kept: boolean;
  onAction: (action: Action) => void;
  onKeep: () => void;
}) {
  const held = heldText(spot);
  const { symbol } = spot;
  return (
    <article aria-label={`${symbol} without a short`} className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 first-of-type:border-t-0">
      <div className="flex-[1_1_280px]">
        <h3 className="flex flex-wrap items-center gap-x-2 text-base font-semibold">
          <CoinLogo logo={spot.logoUrl} symbol={symbol} size={20} />
          {held}
          {spot.valueUsd !== null && <span className="font-normal text-muted-foreground tabular-nums"> ≈ {formatUsdFine(spot.valueUsd)}</span>}
        </h3>
        <p className="mt-0.5 text-sm text-pretty">
          {spot.state === "spotOnly"
            ? unhedgedMessage("spotOnly", held)
            : kept
              ? `You kept ${held}. It isn't hedged: price moves affect you.`
              : unhedgedMessage("closing", held)}
        </p>
      </div>
      <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
        {spot.state === "spotOnly" ? (
          <>
            <Button variant="outline" className="h-11" onClick={() => onAction({ kind: "sellBack", symbol, held })}>
              Sell back to USDC
            </Button>
            <Button variant="outline" className="h-11" onClick={() => onAction({ kind: "retryShort", symbol, held })}>
              Retry short
            </Button>
          </>
        ) : kept ? (
          <Button variant="outline" className="h-11" onClick={() => onAction({ kind: "sell", symbol, held })}>
            Sell<span className="sr-only"> {held}</span>
          </Button>
        ) : (
          <>
            <Button variant="outline" className="h-11" onClick={onKeep}>
              Keep it
            </Button>
            <Button variant="outline" className="h-11" onClick={() => onAction({ kind: "retrySell", symbol, held })}>
              Retry sell
            </Button>
          </>
        )}
      </div>
    </article>
  );
}

const NUM = "sm:text-right";

/** Open hedges, one row each; a row opens to show both legs and their transactions. */
function PositionsTable({ cards, onClose }: { cards: WithLogo<HedgeCard>[]; onClose: (card: HedgeCard) => void }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <div className="overflow-x-auto">
      <table className={cn(TABLE, "min-w-[980px]")}>
        <caption className="sr-only">Your open hedges: the token bought on Jupiter and its short on Phoenix.</caption>
        <thead>
          <tr>
            <th scope="col" className={TH}>
              Market
            </th>
            <th scope="col" className={TH}>
              Size
            </th>
            <th scope="col" className={TH}>
              Leverage
            </th>
            <th scope="col" className={TH}>
              Liquidation distance
            </th>
            <th scope="col" className={cn(TH, "text-right")}>
              Funding earned
            </th>
            <th scope="col" className={cn(TH, "text-right")}>
              P&amp;L
            </th>
            <th scope="col" className={TH}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {cards.map((card) => (
            <PositionRow
              key={card.symbol}
              card={card}
              expanded={expanded === card.symbol}
              onToggle={() => setExpanded((s) => (s === card.symbol ? null : card.symbol))}
              onClose={() => onClose(card)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PositionRow({ card, expanded, onToggle, onClose }: { card: WithLogo<HedgeCard>; expanded: boolean; onToggle: () => void; onClose: () => void }) {
  const { symbol, short } = card;
  const tokens = (n: number) => formatTokenAmount(n, TOKEN_DECIMALS_SHOWN);
  const detailsId = `pf-details-${symbol}`;
  const leverage = card.leverage === null ? null : <span className={leverageTone(Math.round(card.leverage))}>{formatLeverage(card.leverage)}</span>;
  const unhealthy = short?.riskState != null && short.riskState !== "healthy";
  return (
    <>
      <tr className={ROW}>
        <td className={cn(TD, "row-full")}>
          <span className="flex flex-col gap-0.5">
            <MarketCell logo={card.logoUrl} symbol={symbol} />
            <span className="pl-[34px] text-xs text-muted-foreground">Opened {formatDateTime(card.openedAt)}</span>
          </span>
        </td>
        <td data-label="Size" className={TD}>
          <TwoLine
            main={`${tokens(card.spot.units)} ${symbol}`}
            sub={short ? `Short ${tokens(short.size)} ${symbol}-PERP` : <span className="text-warning">No Phoenix short</span>}
          />
        </td>
        <td data-label="Leverage" className={TD}>
          <TwoLine main={leverage ?? <Missing reason="No margin on Phoenix for it" />} sub={`${formatUsd(card.marginUsd)} margin`} />
        </td>
        <td data-label="Liquidation distance" className={TD}>
          <TwoLine
            main={card.liquidationRise === null ? "—" : `${formatPercent(card.liquidationRise, { decimals: 0 })} price rise`}
            sub={
              !short ? (
                <span className="text-warning">Phoenix shows no {symbol} short</span>
              ) : unhealthy ? (
                <span className="text-warning">Margin: {riskLabel(short.riskState!)}</span>
              ) : short.liquidationUsd === null ? (
                "Liquidation price unknown"
              ) : (
                `At ${formatUsd(short.liquidationUsd)}`
              )
            }
          />
        </td>
        <td data-label="Funding earned" className={cn(TD, NUM)}>
          <TwoLine
            className="sm:items-end"
            main={short ? formatUsdFine(short.fundingUsd, { signed: true }) : "—"}
            tone={short && short.fundingUsd > 0 ? "text-positive" : undefined}
            sub={card.nextPaymentUsd === null ? "No payment due" : `Next ${formatUsdFine(card.nextPaymentUsd, { signed: true })} in ${formatMinutes(card.nextPaymentInSeconds)}`}
          />
        </td>
        <td data-label="P&L" className={cn(TD, NUM)}>
          <TwoLine
            className="sm:items-end"
            main={card.netPnlUsd === null ? "—" : formatUsdFine(card.netPnlUsd, { signed: true })}
            tone={card.netPnlUsd === null || card.netPnlUsd === 0 ? undefined : card.netPnlUsd > 0 ? "text-positive" : "text-destructive"}
            sub={card.returnOnCapital === null ? "Return shown after a full day" : `${formatPercent(card.returnOnCapital)} a year on ${formatUsd(card.capitalUsd)}`}
          />
        </td>
        <td className={cn(TD, "row-full")}>
          <span className="flex items-center justify-end gap-1 max-sm:justify-stretch max-sm:[&>button:first-child]:flex-1">
            <Button variant="outline" className="h-9 max-sm:h-11" onClick={onClose} disabled={!short}>
              Close<span className="sr-only">: the {symbol} short, then the spot</span>
            </Button>
            <Button variant="ghost" size="icon" aria-expanded={expanded} aria-controls={detailsId} onClick={onToggle}>
              <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform motion-reduce:transition-none", expanded && "rotate-180")} />
              <span className="sr-only">{expanded ? "Hide" : "Show"} {symbol} details</span>
            </Button>
          </span>
        </td>
      </tr>
      {expanded && (
        <tr id={detailsId} className="bg-muted/30">
          <td colSpan={7} className="row-full px-4 py-3">
            <PositionDetails card={card} />
          </td>
        </tr>
      )}
    </>
  );
}

function PositionDetails({ card }: { card: HedgeCard }) {
  const { symbol, short } = card;
  const tokens = (n: number) => formatTokenAmount(n, TOKEN_DECIMALS_SHOWN);
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-x-4 gap-y-3">
        <Detail term="Spot · Jupiter" tone={card.spot.pnlUsd === null ? undefined : card.spot.pnlUsd >= 0 ? "positive" : "negative"}>
          {tokens(card.spot.units)} {symbol} · {formatUsd(card.spot.costUsd)} → {card.spot.valueUsd === null ? "—" : formatUsdFine(card.spot.valueUsd)}
          {card.spot.pnlUsd !== null && ` · ${formatUsdFine(card.spot.pnlUsd, { signed: true })}`}
        </Detail>
        <Detail term="Short · Phoenix" tone={short?.pnlUsd == null ? undefined : short.pnlUsd >= 0 ? "positive" : "negative"}>
          {short ? (
            <>
              {tokens(short.size)} {symbol}-PERP · {formatUsd(short.entryUsd)} → {short.markUsd === null ? "—" : formatUsd(short.markUsd)}
              {short.pnlUsd !== null && ` · ${formatUsdFine(short.pnlUsd, { signed: true })}`}
            </>
          ) : (
            "No open short"
          )}
        </Detail>
        <Detail term="Fees paid">{formatUsdFine(-card.feesUsd)}</Detail>
        <Detail term="Fees paid back in">
          {card.breakEvenDays === null ? "Not at today's rate" : card.breakEvenDays === 0 ? "Paid back" : formatDecimalDays(card.breakEvenDays)}
        </Detail>
        <Detail term="Net delta">
          {card.netDeltaUnits >= 0 ? "+" : "−"}
          {tokens(Math.abs(card.netDeltaUnits))} {symbol}
          {card.netDeltaUsd !== null && ` ≈ ${formatUsdFine(card.netDeltaUsd, { signed: true })}`}
        </Detail>
        <Detail term="Margin health" tone={short?.riskState && short.riskState !== "healthy" ? "warning" : undefined}>
          {short?.riskState ? riskLabel(short.riskState) : "—"}
        </Detail>
      </dl>
      <div className="flex flex-wrap gap-x-4">
        {card.openSignatures.map((buy, i) => {
          const n = card.openSignatures.length > 1 ? ` ${i + 1}` : "";
          const sell = card.shortSignatures[i];
          return (
            <SolscanLinks
              key={buy}
              context={`${symbol}${n}`}
              links={pairLinks({ signature: buy, label: `Buy${n}` }, sell ? { signature: sell, label: `Short${n}` } : null, `Transaction${n}`)}
            />
          );
        })}
      </div>
    </div>
  );
}

function Detail({ term, tone, children }: { term: string; tone?: "positive" | "negative" | "warning"; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[13px] text-muted-foreground">{term}</dt>
      <dd
        className={cn(
          "text-sm tabular-nums",
          tone === "positive" && "text-positive",
          tone === "negative" && "text-destructive",
          tone === "warning" && "text-warning"
        )}
      >
        {children}
      </dd>
    </div>
  );
}

const TYPE: Record<HistoryRow["kind"], string> = { opened: "Opened", closed: "Closed", soldBack: "Sold back", funding: "Funding" };

function detail(row: HistoryRow): string {
  const tokens = (n: number) => formatTokenAmount(n, TOKEN_DECIMALS_SHOWN);
  if (row.kind === "funding") return `${row.symbol}-PERP ${row.side} on Phoenix`;
  if (row.kind === "opened") {
    const spot = `Bought ${tokens(row.spotUnits)} ${row.spotToken} on Jupiter`;
    if (!row.shortSignature) return `${spot}, no short yet · fees ${formatUsdFine(row.feesUsd)}`;
    return `${spot}, shorted ${tokens(row.shortSize)} ${row.symbol}-PERP on Phoenix at ${formatUsd(row.priceUsd)} · fees ${formatUsdFine(row.feesUsd)}`;
  }
  if (row.kind === "soldBack") return `Sold ${tokens(row.spotUnits)} ${row.spotToken} back to USDC on Jupiter · fees ${formatUsdFine(row.feesUsd)}`;
  const funding = row.fundingUsd === null ? "" : ` · funding ${formatUsdFine(row.fundingUsd, { signed: true })}`;
  const back = `bought back ${tokens(row.shortSize)} ${row.symbol}-PERP at ${formatUsd(row.priceUsd)}${funding}`;
  if (!row.spotSignature) return `Closed the short: ${back}; ${tokens(row.spotUnits)} ${row.spotToken} not sold · fees ${formatUsdFine(row.feesUsd)}`;
  return `Sold ${tokens(row.spotUnits)} ${row.spotToken} on Jupiter, ${back} · fees ${formatUsdFine(row.feesUsd)}`;
}

/**
 * Two steps' links, in the order they were signed. Records from before
 * two-step positions share one signature for both: one link then.
 */
function pairLinks(first: { signature: string; label: string }, second: { signature: string; label: string } | null, sharedLabel: string) {
  if (!second) return [first];
  return second.signature === first.signature ? [{ signature: first.signature, label: sharedLabel }] : [first, second];
}

/** A history row's transactions on Solscan, in the order they were signed. */
function rowLinks(row: Exclude<HistoryRow, { kind: "funding" }>): { signature: string; label: string }[] {
  if (row.kind === "opened") return pairLinks({ signature: row.signature, label: "Buy" }, row.shortSignature ? { signature: row.shortSignature, label: "Short" } : null, "Transaction");
  if (row.kind === "closed") return pairLinks({ signature: row.signature, label: "Short" }, row.spotSignature ? { signature: row.spotSignature, label: "Sell" } : null, "Transaction");
  return [{ signature: row.signature, label: "Sell" }];
}

function History({ rows }: { rows: WithLogo<HistoryRow>[] }) {
  if (rows.length === 0) {
    return <p className={cn(BOX, "p-6 text-muted-foreground")}>Nothing yet. Positions you open with FundFlow and Phoenix funding payments show here.</p>;
  }
  return (
    <div role="region" aria-label="History table, scrolls sideways" tabIndex={0} className={cn(BOX, "relative overflow-x-auto")}>
      <table className={cn(TABLE, "min-w-[760px]")}>
        <caption className="sr-only">Positions opened, closed and sold back with FundFlow, and Phoenix funding payments, newest first.</caption>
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

function PortfolioSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading your portfolio…
      </span>
      <div className="grid grid-cols-4 gap-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[104px]" />
        ))}
      </div>
      <Skeleton className="h-[200px]" />
    </div>
  );
}
