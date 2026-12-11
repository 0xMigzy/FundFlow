"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { cn } from "cn";

import { DataSources } from "@/components/data-sources";
import { PageHeading } from "@/components/page-heading";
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
} from "@/lib/math";
import type { HedgeCard, HistoryRow, PortfolioView, UnhedgedSpot } from "@/lib/portfolio";

const REFRESH_MS = 60_000;
const BOX = "rounded-md border";
const TOKEN_DECIMALS_SHOWN = 4;
const RANGES = [
  { value: "1D", label: "1D", seconds: 86_400, since: "today" },
  { value: "1W", label: "1W", seconds: 7 * 86_400, since: "this week" },
  { value: "All", label: "All", seconds: Infinity, since: "since you started" },
] as const;
type Range = (typeof RANGES)[number]["value"];

type Loaded = { wallet: string; view: PortfolioView } | { wallet: string; error: string };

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
function asPortfolioView(body: unknown): PortfolioView | null {
  if (typeof body !== "object" || body === null) return null;
  if (!("cards" in body && Array.isArray(body.cards) && "history" in body && Array.isArray(body.history))) return null;
  if (!("series" in body && Array.isArray(body.series) && "inHedgesUsd" in body && typeof body.inHedgesUsd === "number")) return null;
  if (!("unhedged" in body && Array.isArray(body.unhedged))) return null;
  // Our own route's typed payload (src/lib/portfolio.ts).
  return body as PortfolioView;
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
        const view = asPortfolioView(await res.json().catch(() => null));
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
  return (
    <section aria-labelledby="pf-title" className="mx-auto flex w-full max-w-[960px] flex-col gap-4">
      <div className="flex flex-col gap-1">
        <PageHeading id="pf-title">Portfolio</PageHeading>
        <DataSources />
      </div>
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
    </section>
  );
}

function PortfolioBody({
  view,
  kept,
  onAction,
  onKeep,
}: {
  view: PortfolioView;
  kept: readonly string[];
  onAction: (action: Action) => void;
  onKeep: (symbol: string) => void;
}) {
  return (
    <>
      <Equity view={view} />
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-x-6 gap-y-4 border-y py-4">
        <Stat
          label="Return on capital"
          value={view.returnOnCapital === null ? <Missing reason="Shown after a full day" /> : formatPercent(view.returnOnCapital)}
          className={view.returnOnCapital !== null && view.returnOnCapital > 0 ? "text-positive" : undefined}
        />
        <Stat label="In positions" value={formatUsd(view.inHedgesUsd)} />
        <Stat
          label="Funding earned"
          value={formatUsdFine(view.fundingEarnedUsd, { signed: true })}
          className={view.fundingEarnedUsd > 0 ? "text-positive" : view.fundingEarnedUsd < 0 ? "text-destructive" : undefined}
        />
      </dl>
      <div className="-mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
        <p>Totals cover open positions. Funding from closed ones is listed in History.</p>
        {view.idleMarginUsd !== null && view.idleMarginUsd > 0 && (
          <p className="flex items-center gap-1 text-sm text-foreground">
            <span className="tabular-nums">Margin on Phoenix: {formatUsdFine(view.idleMarginUsd)}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onAction({ kind: "withdraw" })}
              className="inline-flex min-h-11 items-center px-1 font-medium underline underline-offset-4 hover:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-8"
            >
              Withdraw<span className="sr-only"> the margin no open position needs</span>
            </button>
          </p>
        )}
      </div>

      {view.unhedged.length > 0 && (
        <section aria-labelledby="pf-unhedged" className="flex flex-col gap-2">
          <h2 id="pf-unhedged" className="mt-2 text-lg font-semibold">
            Not hedged
          </h2>
          {view.unhedged.map((u) => (
            <UnhedgedRow key={`${u.symbol}-${u.state}`} spot={u} kept={kept.includes(u.symbol)} onAction={onAction} onKeep={() => onKeep(u.symbol)} />
          ))}
        </section>
      )}

      <h2 className="mt-2 text-lg font-semibold">Open positions</h2>
      {view.cards.length === 0 ? (
        <p className={cn(BOX, "p-6 text-muted-foreground")}>
          Nothing open. Start from{" "}
          <Link href="/earn" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">
            Earn
          </Link>
          .
        </p>
      ) : (
        view.cards.map((card) => (
          <HedgeCardView
            key={card.symbol}
            card={card}
            onClose={() => onAction({ kind: "close", symbol: card.symbol, held: `${formatTokenAmount(card.spot.units, TOKEN_DECIMALS_SHOWN)} ${card.symbol}` })}
          />
        ))
      )}

      <h2 id="pf-history" className="mt-2 text-lg font-semibold">
        History
      </h2>
      <History rows={view.history} />
      <p className="text-[13px] text-muted-foreground">
        FundFlow tags trades it sends for you. Funding payments and trades you place on a venue&apos;s own site show that venue.
      </p>
    </>
  );
}

function Equity({ view }: { view: PortfolioView }) {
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

function Stat({ label, value, className }: { label: string; value: React.ReactNode; className?: string }) {
  return (
    <div>
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className={cn("mt-1 text-[22px] font-semibold tabular-nums", className)}>{value}</dd>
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
  spot: UnhedgedSpot;
  kept: boolean;
  onAction: (action: Action) => void;
  onKeep: () => void;
}) {
  const held = heldText(spot);
  const { symbol } = spot;
  return (
    <article aria-label={`${symbol} without a short`} className={cn(BOX, "flex flex-wrap items-center justify-between gap-3 p-4")}>
      <div className="flex-[1_1_280px]">
        <h3 className="text-base font-semibold">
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

function HedgeCardView({ card, onClose }: { card: HedgeCard; onClose: () => void }) {
  const { symbol, short } = card;
  const healthy = short?.riskState === "healthy";
  const tokens = (n: number) => formatTokenAmount(n, TOKEN_DECIMALS_SHOWN);
  const riseAway = card.liquidationRise === null ? null : `${formatPercent(card.liquidationRise, { decimals: 0 })} price rise away`;
  const leverage = card.leverage === null ? null : <span className={leverageTone(Math.round(card.leverage))}>{formatLeverage(card.leverage)}</span>;
  return (
    <article aria-label={`${symbol} on Jupiter and Phoenix`} className={cn(BOX, "flex flex-wrap items-center gap-4 p-4")}>
      <div className="flex-[1_1_240px]">
        <h3 className="text-base font-semibold">{symbol} · Jupiter + Phoenix</h3>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          {tokens(card.spot.units)} {symbol} spot + {short ? `${tokens(short.size)} ${symbol}-PERP short` : "no Phoenix short"}
          {leverage && <> · {leverage}</>} · opened {formatDateTime(card.openedAt)}
        </p>
      </div>
      <div className="flex-[1_1_160px]">
        <div className="text-[13px] text-muted-foreground">Return on capital</div>
        <div
          className={cn(
            "text-[22px] font-semibold tabular-nums",
            card.returnOnCapital !== null && card.returnOnCapital > 0 && "text-positive"
          )}
        >
          {card.returnOnCapital === null ? <Missing reason="Shown after a full day" /> : formatPercent(card.returnOnCapital)}
        </div>
        <div className="text-xs text-muted-foreground">On {formatUsd(card.capitalUsd)} put in</div>
      </div>
      <div className="flex-[1_1_180px]">
        <div className="text-[13px] text-muted-foreground">Margin health</div>
        {short?.riskState ? (
          <div className={cn("font-semibold", healthy ? "text-foreground" : "text-warning")}>
            {riskLabel(short.riskState)}
            {riseAway && ` · ${riseAway}`}
          </div>
        ) : (
          <div className="font-semibold text-warning">Phoenix shows no {symbol} short</div>
        )}
      </div>
      <div className="flex-[1_1_160px]">
        <div className="text-[13px] text-muted-foreground">Next payment</div>
        <div className="tabular-nums">
          {card.nextPaymentUsd === null ? "—" : `${formatUsdFine(card.nextPaymentUsd, { signed: true })} in ${formatMinutes(card.nextPaymentInSeconds)}`}
        </div>
      </div>
      <Button variant="outline" className="h-9 max-sm:h-11 max-sm:w-full" onClick={onClose} disabled={!short}>
        Close<span className="sr-only">: the {symbol} short, then the spot</span>
      </Button>

      <dl className="grid w-full gap-x-4 gap-y-3 border-t pt-3 sm:grid-cols-2">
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
      </dl>

      <dl className="grid w-full grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-4 gap-y-3 border-t pt-3">
        <Detail term="Funding earned" tone={short && short.fundingUsd > 0 ? "positive" : undefined}>
          {short ? formatUsdFine(short.fundingUsd, { signed: true }) : "—"}
        </Detail>
        <Detail term="Fees paid">{formatUsdFine(-card.feesUsd)}</Detail>
        <Detail term="Net PnL" tone={card.netPnlUsd === null ? undefined : card.netPnlUsd >= 0 ? "positive" : "negative"}>
          {card.netPnlUsd === null ? "—" : formatUsdFine(card.netPnlUsd, { signed: true })}
        </Detail>
        <Detail term="Net delta">
          {card.netDeltaUnits >= 0 ? "+" : "−"}
          {tokens(Math.abs(card.netDeltaUnits))} {symbol}
          {card.netDeltaUsd !== null && ` ≈ ${formatUsdFine(card.netDeltaUsd, { signed: true })}`}
        </Detail>
        <Detail term="Fees paid back in">
          {card.breakEvenDays === null ? "Not at today's rate" : card.breakEvenDays === 0 ? "Paid back" : formatDecimalDays(card.breakEvenDays)}
        </Detail>
        <Detail term="Leverage">{leverage ?? <Missing reason="No margin on Phoenix for it" />}</Detail>
        <Detail term="Liquidation price">{short?.liquidationUsd == null ? "—" : formatUsd(short.liquidationUsd)}</Detail>
        <Detail term="Distance to liquidation">{riseAway ?? "—"}</Detail>
      </dl>

      <div className="flex w-full flex-wrap gap-x-4 border-t pt-2">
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
    </article>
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
const TH = "px-2 py-2.5 font-medium whitespace-nowrap";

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

function History({ rows }: { rows: HistoryRow[] }) {
  if (rows.length === 0) {
    return <p className={cn(BOX, "p-6 text-muted-foreground")}>Nothing yet. Positions you open with FundFlow and Phoenix funding payments show here.</p>;
  }
  return (
    <div role="region" aria-labelledby="pf-history" tabIndex={0} className={cn(BOX, "relative overflow-x-auto")}>
      <table className="table-cards w-full min-w-[760px] border-collapse text-sm">
        <caption className="sr-only">Positions opened, closed and sold back with FundFlow, and Phoenix funding payments, newest first.</caption>
        <thead>
          <tr className="border-b text-left">
            <th scope="col" className={cn(TH, "px-4")}>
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
            <th scope="col" className={cn(TH, "px-4 text-right")}>
              Transaction
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.kind}-${row.signature ?? row.time}-${row.symbol}`} className="border-t">
              <td data-label="Time" className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                {formatDateTime(row.time)}
              </td>
              <td data-label="Type" className="px-2 py-3 font-medium whitespace-nowrap">
                {TYPE[row.kind]}
              </td>
              <td data-label="Details" className="row-full px-2 py-3">
                {detail(row)}
              </td>
              <td
                data-label="Amount"
                className={cn(
                  "px-2 py-3 text-right whitespace-nowrap tabular-nums",
                  row.kind === "funding" && (row.amountUsd >= 0 ? "text-positive" : "text-destructive")
                )}
              >
                {row.kind === "funding" ? formatUsdFine(row.amountUsd, { signed: true }) : formatUsd(row.amountUsd)}
              </td>
              <td data-label="Sent from" className={cn("px-2 py-3 whitespace-nowrap", row.source === "FundFlow" ? "font-medium" : "text-muted-foreground")}>
                {row.source}
              </td>
              <td className="row-full px-4 py-3 text-right whitespace-nowrap">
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
      <Skeleton className="h-[290px]" />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[60px]" />
        ))}
      </div>
      <Skeleton className="h-[140px]" />
    </div>
  );
}
