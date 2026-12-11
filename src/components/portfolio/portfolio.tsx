"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { Check, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { PageHeading } from "@/components/page-heading";
import { RiskLine } from "@/components/risk-line";
import { CloseDialog } from "@/components/portfolio/close-dialog";
import { Segmented } from "@/components/scanner/segmented";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { solscanTransactionUrl } from "@/lib/hedge-flow";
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
} from "@/lib/math";
import type { HedgeCard, HistoryRow, PortfolioView } from "@/lib/portfolio";

const REFRESH_MS = 60_000;
const CARD = "rounded-[14px] border bg-card shadow-sm";
const TOKEN_DECIMALS_SHOWN = 4;
const RANGES = [
  { value: "1D", label: "1D", seconds: 86_400, since: "today" },
  { value: "1W", label: "1W", seconds: 7 * 86_400, since: "this week" },
  { value: "All", label: "All", seconds: Infinity, since: "since you started" },
] as const;
type Range = (typeof RANGES)[number]["value"];

type Loaded = { wallet: string; view: PortfolioView } | { wallet: string; error: string };

/** /api/portfolio's answer, or null for anything else (an error body, an error page). */
function asPortfolioView(body: unknown): PortfolioView | null {
  if (typeof body !== "object" || body === null) return null;
  if (!("cards" in body && Array.isArray(body.cards) && "history" in body && Array.isArray(body.history))) return null;
  if (!("series" in body && Array.isArray(body.series) && "inHedgesUsd" in body && typeof body.inHedgesUsd === "number")) return null;
  // Our own route's typed payload (src/lib/portfolio.ts).
  return body as PortfolioView;
}

/** The connected wallet's one-click hedges, equity and history. */
export function Portfolio() {
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  const wallet = publicKey?.toBase58() ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reload, setReload] = useState(0);
  const [closing, setClosing] = useState<{ symbol: string; margin: string; session: number; open: boolean } | null>(null);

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
    <section aria-labelledby="pf-title" className="flex flex-col gap-4">
      <PageHeading id="pf-title">Portfolio</PageHeading>
      {!wallet ? (
        <div className={cn(CARD, "flex flex-col items-start gap-3 p-6")}>
          <p className="text-muted-foreground">Connect a wallet to see the hedges you opened with FundFlow, their funding and their history.</p>
          <Button className="h-11" onClick={() => setVisible(true)}>
            Connect wallet
          </Button>
        </div>
      ) : !current ? (
        <PortfolioSkeleton />
      ) : "error" in current ? (
        <div role="alert" className={cn(CARD, "flex flex-col items-start gap-3 p-6")}>
          <p>{current.error}</p>
          <Button variant="outline" className="h-11" onClick={() => setReload((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <PortfolioBody
          view={current.view}
          onClose={(card) => setClosing((c) => ({ symbol: card.symbol, margin: card.margin, session: (c?.session ?? 0) + 1, open: true }))}
        />
      )}
      {closing && (
        <CloseDialog
          key={closing.session}
          symbol={closing.symbol}
          margin={closing.margin}
          open={closing.open}
          onOpenChange={(open) => setClosing((c) => (c ? { ...c, open } : c))}
          onClosed={() => setReload((n) => n + 1)}
        />
      )}
    </section>
  );
}

function PortfolioBody({ view, onClose }: { view: PortfolioView; onClose: (card: HedgeCard) => void }) {
  return (
    <>
      <Equity view={view} />
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
        <Stat
          label="Return on capital"
          value={view.returnOnCapital === null ? <Missing reason="Shown after a full day" /> : formatPercent(view.returnOnCapital)}
          className={view.returnOnCapital !== null && view.returnOnCapital > 0 ? "text-positive" : undefined}
        />
        <Stat label="In hedges" value={formatUsd(view.inHedgesUsd)} />
        <Stat
          label="Funding earned"
          value={formatUsdFine(view.fundingEarnedUsd, { signed: true })}
          className={view.fundingEarnedUsd > 0 ? "text-positive" : view.fundingEarnedUsd < 0 ? "text-destructive" : undefined}
        />
        <Stat
          label="Staking earned"
          value={view.stakingEarnedUsd === null ? <Missing reason="A stake pool isn't answering" /> : formatUsdFine(view.stakingEarnedUsd, { signed: true })}
          className={view.stakingEarnedUsd !== null && view.stakingEarnedUsd > 0 ? "text-positive" : undefined}
        />
      </dl>
      <p className="-mt-1 text-[13px] text-muted-foreground">
        Totals cover open hedges. Staking is what a staked token held as margin earned since you bought it, apart from funding. Funding
        from closed hedges is listed in History.
      </p>
      <RiskLine />

      <h2 className="mt-2 text-lg font-semibold">Open hedges</h2>
      {view.cards.length === 0 ? (
        <p className={cn(CARD, "p-6 text-muted-foreground")}>
          No open hedges. Open one from{" "}
          <Link href="/earn" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">
            Earn
          </Link>
          .
        </p>
      ) : (
        view.cards.map((card) => <HedgeCardView key={card.symbol} card={card} onClose={() => onClose(card)} />)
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
    <section aria-labelledby="pf-equity" className={cn(CARD, "flex flex-col gap-3 p-6 max-sm:p-5")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="pf-equity" className="text-sm font-medium text-muted-foreground">
            Equity
          </h2>
          <p className="mt-1 font-mono text-[30px] font-semibold">{view.equityUsd === null ? "—" : formatUsd(view.equityUsd)}</p>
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
                <path d={s.area} className="fill-positive/12 stroke-none" />
                <path d={s.line} className="fill-none stroke-positive" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                {s.dot && <circle cx={s.dot[0]} cy={s.dot[1]} r={3} className="fill-positive" vectorEffect="non-scaling-stroke" />}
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
    <div className={cn(CARD, "px-4 py-3.5")}>
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className={cn("mt-1 font-mono text-[22px] font-semibold", className)}>{value}</dd>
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

function HedgeCardView({ card, onClose }: { card: HedgeCard; onClose: () => void }) {
  const { symbol, short } = card;
  const efficient = card.margin !== "usdc";
  // An efficient hedge's spot leg is its margin token, held on Phoenix.
  const spotToken = efficient ? card.margin : symbol;
  const healthy = short?.riskState === "healthy";
  const tokens = (n: number) => formatTokenAmount(n, TOKEN_DECIMALS_SHOWN);
  const riseAway = card.liquidationRise === null ? null : `${formatPercent(card.liquidationRise, { decimals: 0 })} price rise away`;
  return (
    <article aria-label={`${symbol} hedge on Phoenix`} className={cn(CARD, "flex flex-wrap items-center gap-4 p-4")}>
      <div className="flex-[1_1_240px]">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold">{symbol} hedge · Phoenix</h3>
          {efficient && (
            <Badge variant="secondary" className="text-[13px]">
              {card.margin} margin
            </Badge>
          )}
        </div>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          {tokens(card.spot.units)} {spotToken} {efficient ? "on Phoenix" : "spot"} +{" "}
          {short ? `${tokens(short.size)} ${symbol}-PERP short` : "no Phoenix short"}
          {card.leverage !== null && ` · ${formatLeverage(card.leverage)}`} · opened {formatDateTime(card.openedAt)}
        </p>
      </div>
      <div className="flex-[1_1_160px]">
        <div className="text-[13px] text-muted-foreground">Return on capital</div>
        <div
          className={cn(
            "font-mono text-[22px] font-semibold",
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
          <div className={cn("flex items-center gap-1.5 font-semibold", healthy ? "text-positive" : "text-warning")}>
            {healthy ? <Check aria-hidden="true" className="size-3.5" strokeWidth={3} /> : <TriangleAlert aria-hidden="true" className="size-3.5" />}
            {riskLabel(short.riskState)}
            {riseAway && ` · ${riseAway}`}
          </div>
        ) : (
          <div className="font-semibold text-warning">Phoenix shows no {symbol} short</div>
        )}
      </div>
      <div className="flex-[1_1_160px]">
        <div className="text-[13px] text-muted-foreground">Next payment</div>
        <div className="font-mono">
          {card.nextPaymentUsd === null ? "—" : `${formatUsdFine(card.nextPaymentUsd, { signed: true })} in ${formatMinutes(card.nextPaymentInSeconds)}`}
        </div>
      </div>
      <Button variant="outline" className="h-9 max-sm:h-11 max-sm:w-full" onClick={onClose} disabled={!short}>
        Close both legs<span className="sr-only">: {symbol} hedge</span>
      </Button>

      <dl className="grid w-full gap-x-4 gap-y-3 border-t pt-3 sm:grid-cols-2">
        <Detail
          term={efficient ? `Spot · ${card.margin} on Phoenix` : "Spot · Jupiter"}
          tone={card.spot.pnlUsd === null ? undefined : card.spot.pnlUsd >= 0 ? "positive" : "negative"}
        >
          {tokens(card.spot.units)} {spotToken} · {formatUsd(card.spot.costUsd)} → {card.spot.valueUsd === null ? "—" : formatUsdFine(card.spot.valueUsd)}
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
        {card.kind === "staked" && (
          <Detail term="Staking earned" tone={card.stakingUsd !== null && card.stakingUsd > 0 ? "positive" : undefined}>
            {card.stakingUsd === null ? <Missing reason={`${card.margin}'s stake pool isn't answering`} /> : formatUsdFine(card.stakingUsd, { signed: true })}
          </Detail>
        )}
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
        <Detail term="Leverage">
          {card.leverage === null ? <Missing reason={`Phoenix's haircut on ${card.margin} isn't available`} /> : formatLeverage(card.leverage)}
        </Detail>
        <Detail term="Liquidation price">
          {short?.liquidationUsd == null ? "—" : formatUsd(short.liquidationUsd)}
          {riseAway && ` · ${riseAway}`}
        </Detail>
        {efficient && card.margin !== "SOL" && (
          <Detail term="Peg · via CoinGecko" tone={card.peg?.flagged ? "warning" : undefined}>
            {card.peg === null ? (
              <Missing reason="CoinGecko has no price for it right now" />
            ) : (
              `${formatPercent(card.peg.gap, { signed: true, decimals: 2 })} vs ${symbol}${card.kind === "staked" ? " × stake rate" : ""}`
            )}
          </Detail>
        )}
      </dl>

      {efficient && (card.peg?.flagged || card.marginUsd === 0) && (
        <ul className="flex w-full flex-col gap-1 text-[13px] text-warning">
          {card.peg?.flagged && (
            <li className="flex items-start gap-1.5">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
              {card.margin} trades {formatPercent(Math.abs(card.peg.gap), { decimals: 2 })} {card.peg.gap < 0 ? "below" : "above"} what it&apos;s
              worth in {symbol} on CoinGecko.
            </li>
          )}
          {card.marginUsd === 0 && (
            <li className="flex items-start gap-1.5">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
              If {card.margin}&apos;s price feed stalls, the short can be liquidated.
            </li>
          )}
        </ul>
      )}

      <div className="flex w-full flex-wrap gap-x-4 border-t pt-2">
        {card.openSignatures.map((signature, i) => (
          <a
            key={signature}
            href={solscanTransactionUrl(signature)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center text-[13px] underline-offset-4 hover:underline"
          >
            Opening transaction{card.openSignatures.length > 1 ? ` ${i + 1}` : ""} on Solscan
            <span className="sr-only">: {symbol} hedge (opens in a new tab)</span>
            <span aria-hidden="true">&nbsp;↗</span>
          </a>
        ))}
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
          "font-mono text-sm",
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

const TYPE: Record<HistoryRow["kind"], string> = { opened: "Hedge opened", closed: "Hedge closed", funding: "Funding" };
const TH = "px-2 py-2.5 font-medium whitespace-nowrap";

function detail(row: HistoryRow): string {
  const tokens = (n: number) => formatTokenAmount(n, TOKEN_DECIMALS_SHOWN);
  if (row.kind === "funding") return `${row.symbol}-PERP ${row.side} on Phoenix`;
  if (row.kind === "opened") {
    const margin = row.spotToken === row.symbol ? "" : " as Phoenix margin";
    const spot = `Bought ${tokens(row.spotUnits)} ${row.spotToken} on Jupiter${margin}`;
    return `${spot}, shorted ${tokens(row.shortSize)} ${row.symbol}-PERP on Phoenix at ${formatUsd(row.priceUsd)} · fees ${formatUsdFine(row.feesUsd)}`;
  }
  const funding = row.fundingUsd === null ? "" : ` · funding ${formatUsdFine(row.fundingUsd, { signed: true })}`;
  return `Sold ${tokens(row.spotUnits)} ${row.spotToken} on Jupiter, bought back ${tokens(row.shortSize)} ${row.symbol}-PERP at ${formatUsd(row.priceUsd)}${funding} · fees ${formatUsdFine(row.feesUsd)}`;
}

function History({ rows }: { rows: HistoryRow[] }) {
  if (rows.length === 0) {
    return <p className={cn(CARD, "p-6 text-muted-foreground")}>Nothing yet. Hedges you open with FundFlow and Phoenix funding payments show here.</p>;
  }
  return (
    <div role="region" aria-labelledby="pf-history" tabIndex={0} className={cn(CARD, "relative overflow-x-auto")}>
      <table className="table-cards w-full min-w-[760px] border-collapse text-sm">
        <caption className="sr-only">Hedges opened and closed with FundFlow, and Phoenix funding payments, newest first.</caption>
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
                  "px-2 py-3 text-right font-mono whitespace-nowrap",
                  row.kind === "funding" && (row.amountUsd >= 0 ? "text-positive" : "text-destructive")
                )}
              >
                {row.kind === "funding" ? formatUsdFine(row.amountUsd, { signed: true }) : formatUsd(row.amountUsd)}
              </td>
              <td data-label="Sent from" className="px-2 py-3 whitespace-nowrap">
                <span
                  className={cn(
                    "rounded-lg px-2 py-0.5 text-xs font-medium",
                    row.source === "FundFlow" ? "bg-foreground text-card" : "bg-muted text-muted-foreground"
                  )}
                >
                  {row.source}
                </span>
              </td>
              <td className="row-full px-4 py-3 text-right whitespace-nowrap">
                {row.signature ? (
                  <a
                    href={solscanTransactionUrl(row.signature)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center text-[13px] underline-offset-4 hover:underline sm:min-h-0"
                  >
                    Solscan
                    <span className="sr-only">
                      : {TYPE[row.kind]}, {formatDateTime(row.time)} (opens in a new tab)
                    </span>
                    <span aria-hidden="true">&nbsp;↗</span>
                  </a>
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
      <Skeleton className="h-[290px] rounded-[14px]" />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[84px] rounded-[14px]" />
        ))}
      </div>
      <Skeleton className="h-[140px] rounded-[14px]" />
    </div>
  );
}
