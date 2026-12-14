"use client";

import { startTransition, useDeferredValue, useEffect, useState, ViewTransition } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { cn } from "cn";
import { Download, Share2 } from "lucide-react";
import { toast } from "sonner";

import { portfolioLiveSources } from "@/components/live-sources";
import { LiveStatus } from "@/components/live-status";
import { PageHeader } from "@/components/page-header";
import { PageView } from "@/components/page-view";
import { ActivePositions } from "@/components/portfolio/active-positions";
import { CloseDialog, WithdrawDialog } from "@/components/portfolio/close-dialog";
import { ClosedPositions } from "@/components/portfolio/closed-positions";
import { Equity, History } from "@/components/portfolio/history";
import { BOX, downloadHistory, Missing, toneOf, type Action, type ShareTarget } from "@/components/portfolio/parts";
import { ShareDialog } from "@/components/portfolio/share-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsIndicator, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useNow } from "@/components/use-polled-data";
import { useSessionState } from "@/components/use-session-state";
import { formatInteger, formatPercent, formatUsd, formatUsdFine } from "@/lib/math";
import type { PortfolioPayload } from "@/lib/portfolio-data";
import { portfolioShareSubject } from "@/lib/share-card";

const REFRESH_MS = 60_000;
/** One refresh plus the request's own time: older than this, a refresh was missed and the figures aren't live. */
const EXPECTED_MS = REFRESH_MS + 15_000;

type Tab = "active" | "closed";
const parseTab = (stored: unknown): Tab | null => (stored === "active" || stored === "closed" ? stored : null);
const parseKeys = (stored: unknown): string[] | null => (Array.isArray(stored) ? stored.filter((s): s is string => typeof s === "string") : null);
const NO_KEYS: string[] = [];

type Loaded = { wallet: string; view: PortfolioPayload } | { wallet: string; error: string };

/** /api/portfolio's answer, or null for anything else (an error body, an error page). */
function asPortfolioPayload(body: unknown): PortfolioPayload | null {
  if (typeof body !== "object" || body === null) return null;
  if (!("cards" in body && Array.isArray(body.cards) && "history" in body && Array.isArray(body.history))) return null;
  if (!("series" in body && Array.isArray(body.series) && "inHedgesUsd" in body && typeof body.inHedgesUsd === "number")) return null;
  if (!("unhedged" in body && Array.isArray(body.unhedged) && "closedPositions" in body && Array.isArray(body.closedPositions))) return null;
  // Our own route's typed payload (src/lib/portfolio.ts).
  return body as PortfolioPayload;
}

/** The connected wallet's positions, open and closed, what they've earned, and every step signed. */
export function Portfolio() {
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  const wallet = publicKey?.toBase58() ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reload, setReload] = useState(0);
  const [action, setAction] = useState<(Action & { session: number; open: boolean }) | null>(null);
  const [share, setShare] = useState<(ShareTarget & { session: number; open: boolean }) | null>(null);
  const start = (next: Action) => setAction((a) => ({ ...next, session: (a?.session ?? 0) + 1, open: true }));
  const openShare = (target: ShareTarget) => setShare((s) => ({ ...target, session: (s?.session ?? 0) + 1, open: true }));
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
        else setLoaded((prev) => (prev?.wallet === wallet && "view" in prev ? prev : { wallet, error: "Phoenix or Jupiter isn't responding." }));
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
  const asOfMs = view ? view.asOf * 1000 : null;
  const now = useNow(asOfMs ?? 0);
  return (
    <PageView>
      <PageHeader
        title="Portfolio"
        subtitle="Track your cash & carry hedges and close them"
        status={wallet && <LiveStatus sources={portfolioLiveSources(asOfMs, current !== null && "error" in current, now, EXPECTED_MS)} />}
      />
      {!wallet ? (
        <div className={cn(BOX, "flex flex-col items-start gap-3 p-6")}>
          <p className="font-medium">Connect a wallet to see your positions</p>
          <p className="max-w-prose text-muted-foreground text-pretty">
            Your positions live on-chain: the coin on Jupiter, the short on Phoenix. FundFlow reads them with your public address.
            Nothing is sent unless you sign it.
          </p>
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
        <PortfolioBody view={current.view} onAction={start} onShare={openShare} />
      )}
      {action && dialog && action.kind === "close" && <CloseDialog key={`close:${action.session}`} {...dialog} symbol={action.symbol} sale={action.sale} />}
      {action && dialog && action.kind === "withdraw" && <WithdrawDialog key={`withdraw:${action.session}`} {...dialog} />}
      {share && (
        <ShareDialog
          key={`share:${share.session}`}
          open={share.open}
          onOpenChange={(open) => setShare((s) => (s ? { ...s, open } : s))}
          subject={share.subject}
          logoUrl={share.logoUrl}
        />
      )}
    </PageView>
  );
}

function PortfolioBody({
  view,
  onAction,
  onShare,
}: {
  view: PortfolioPayload;
  onAction: (action: Action) => void;
  onShare: (target: ShareTarget) => void;
}) {
  const [tab, setTab] = useSessionState<Tab>("portfolio:tab", "active", parseTab);
  // The panel follows a deferred copy, so its swap runs as a view transition (a crossfade).
  const shownTab = useDeferredValue(tab);
  const [expanded, setExpanded] = useSessionState("portfolio:expanded", NO_KEYS, parseKeys);
  const portfolioShare = portfolioShareSubject(view);
  const idle = view.idleMarginUsd !== null && view.idleMarginUsd > 0 ? view.idleMarginUsd : null;

  return (
    <>
      <section aria-labelledby="pf-summary" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="pf-summary" className="text-lg font-semibold">
            Summary
          </h2>
          <Button
            variant="outline"
            className="h-9 max-sm:h-11"
            disabled={!portfolioShare}
            title={portfolioShare ? undefined : "Available once a position is priced"}
            onClick={() => portfolioShare && onShare({ subject: portfolioShare, logoUrl: null })}
          >
            <Share2 aria-hidden="true" />
            Share<span className="sr-only"> portfolio PnL</span>
          </Button>
        </div>
        <dl className="grid grid-cols-5 gap-3 max-lg:grid-cols-3 max-sm:grid-cols-2">
          <Stat label="Deployed capital" sub="Spot cost plus margin of open positions">
            {formatUsd(view.inHedgesUsd)}
          </Stat>
          <Stat
            label="Funding earned"
            tone={toneOf(view.totalFundingUsd)}
            sub={view.realisedPending > 0 ? `Open and closed; ${formatInteger(view.realisedPending)} pending on Phoenix` : "Open and closed"}
          >
            {formatUsdFine(view.totalFundingUsd, { signed: true })}
          </Stat>
          <div className={cn(BOX, "flex flex-col gap-1 p-4 max-lg:col-span-1 max-sm:col-span-2")}>
            <dt className="text-[13px] text-muted-foreground">Net PnL</dt>
            <dd className="flex items-baseline justify-between gap-2 text-sm">
              <span className="text-muted-foreground">Unrealised</span>
              <span className={cn("text-lg font-semibold tabular-nums", toneOf(view.unrealisedPnlUsd))}>
                {view.unrealisedPnlUsd === null ? <Missing reason="Waiting for a live price" /> : formatUsdFine(view.unrealisedPnlUsd, { signed: true })}
              </span>
            </dd>
            <dd className="flex items-baseline justify-between gap-2 text-sm">
              <span className="text-muted-foreground">Realised{view.realisedPending > 0 && " (excl. pending funding)"}</span>
              <span className={cn("text-lg font-semibold tabular-nums", toneOf(view.realisedPnlUsd))}>{formatUsdFine(view.realisedPnlUsd, { signed: true })}</span>
            </dd>
          </div>
          <Stat label="Return on capital" tone={toneOf(view.netReturn)} sub="Net PnL ÷ capital, open and closed">
            {view.netReturn === null ? <Missing reason="Waiting for a live price, or no position yet" /> : formatPercent(view.netReturn, { signed: true, decimals: 2 })}
          </Stat>
          <Stat
            label="Active positions"
            sub={view.unhedged.length > 0 ? `${formatInteger(view.unhedged.length)} not hedged` : `${formatInteger(view.closedPositions.length)} closed`}
          >
            {formatInteger(view.cards.length)}
          </Stat>
        </dl>
        <p className="text-[13px] text-muted-foreground text-pretty">
          Based on FundFlow&apos;s records, your Phoenix account and live prices. Deposits, withdrawals and transfers don&apos;t count as profit.
        </p>
        {idle !== null && (
          <div className={cn(BOX, "flex flex-wrap items-center justify-between gap-3 px-4 py-2")}>
            <p className="text-sm">
              <span className="font-medium tabular-nums">{formatUsdFine(idle)}</span> of Phoenix margin is unused.
            </p>
            <Button variant="outline" className="h-9 max-sm:h-11 max-sm:w-full" onClick={() => onAction({ kind: "withdraw" })}>
              Withdraw<span className="sr-only"> the margin no open position needs</span>
            </Button>
          </div>
        )}
      </section>

      <Tabs value={tab} onValueChange={(next) => startTransition(() => setTab(next as Tab))} className="gap-3">
        <TabsList aria-label="Positions" className="h-auto p-1 max-sm:w-full">
          <TabsIndicator className="border-primary/40 bg-accent shadow-none" />
          <TabsTrigger value="active" className="min-h-10 px-4 data-active:text-accent-foreground max-sm:flex-1">
            Active positions <span className="text-muted-foreground tabular-nums">{formatInteger(view.cards.length + view.unhedged.length)}</span>
          </TabsTrigger>
          <TabsTrigger value="closed" className="min-h-10 px-4 data-active:text-accent-foreground max-sm:flex-1">
            Closed positions <span className="text-muted-foreground tabular-nums">{formatInteger(view.closedPositions.length)}</span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value={tab}>
          <ViewTransition key={shownTab} enter="ff-swap" exit="ff-swap" default="none">
            {shownTab === "active" ? (
              <ActivePositions
                view={view}
                expanded={expanded}
                onToggle={(symbol) => setExpanded((keys) => (keys.includes(symbol) ? keys.filter((k) => k !== symbol) : [...keys, symbol]))}
                onAction={onAction}
                onShare={onShare}
              />
            ) : (
              <ClosedPositions view={view} onShare={onShare} />
            )}
          </ViewTransition>
        </TabsContent>
      </Tabs>

      <section aria-labelledby="pf-history" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="pf-history" className="text-lg font-semibold">
            History
          </h2>
          <Button
            variant="outline"
            className="h-9 max-sm:h-11"
            disabled={view.history.length === 0}
            onClick={() => {
              downloadHistory("fundflow-history.csv", view.history);
              toast.success("History exported", { description: "fundflow-history.csv" });
            }}
          >
            <Download aria-hidden="true" />
            Export CSV
          </Button>
        </div>
        <History rows={view.history} />
        <p className="text-[13px] text-muted-foreground">
          &ldquo;Sent from&rdquo; shows FundFlow for trades FundFlow sent for you. Funding payments and trades you place on a venue&apos;s own site show that venue.
        </p>
      </section>

      <Equity view={view} />
    </>
  );
}

function Stat({ label, sub, tone, children }: { label: string; sub: string; tone?: string; children: React.ReactNode }) {
  return (
    <div className={cn(BOX, "flex flex-col gap-1 p-4")}>
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className={cn("text-[22px] leading-tight font-semibold tabular-nums", tone)}>{children}</dd>
      <dd className="text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}

function PortfolioSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading your portfolio…
      </span>
      <div className="grid grid-cols-5 gap-3 max-lg:grid-cols-3 max-sm:grid-cols-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-[104px]" />
        ))}
      </div>
      <Skeleton className="h-10 w-72 max-sm:w-full" />
      <Skeleton className="h-[200px]" />
    </div>
  );
}
