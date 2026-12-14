"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { CircleCheck, CircleDashed, CircleMinus, CircleX, Loader2, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { checkLinesFor, checksFor, ticketFees } from "@/components/earn/figures";
import { parseCollateral, parseEarnData, parseQuote, useJson } from "@/components/earn/use-json";
import { plan } from "@/components/hedge/hedge-plan";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TRUST_NOTE } from "@/components/hedge/transaction-dialog";
import { useNow } from "@/components/use-polled-data";
import { useWalletBalances } from "@/components/wallet/use-wallet-balances";
import { EXAMPLE_HOLD_DAYS, freshnessBySource, type EarnData } from "@/lib/earn-view";
import { ATOMIC_NOTE, NETWORK_FEE_NOTE } from "@/lib/hedge-flow";
import {
  executionReviewChecks,
  marketReviewChecks,
  reviewVerdict,
  type CheckStatus,
  type ReviewCheck,
} from "@/lib/hedge-review";
import { formatLeverage, formatPercent, formatTokenUsd, formatUsd, formatUsdFine, sumTokenUnits } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** /api/quote's ceiling on a quote. */
const MAX_QUOTE_USD = 1_000_000;

const STATUS: Record<CheckStatus, { word: string; icon: typeof CircleCheck; tone: string }> = {
  pending: { word: "Pending", icon: CircleDashed, tone: "text-muted-foreground" },
  checking: { word: "Checking", icon: Loader2, tone: "text-primary-ink [&>svg]:animate-spin" },
  passed: { word: "Passed", icon: CircleCheck, tone: "text-positive" },
  warning: { word: "Warning", icon: TriangleAlert, tone: "text-warning" },
  failed: { word: "Failed", icon: CircleX, tone: "text-destructive" },
  unavailable: { word: "Unavailable", icon: CircleMinus, tone: "text-muted-foreground" },
};

/**
 * Review hedge: fresh CoinGecko market checks and execution checks (each Pending → Checking → its result as
 * the real answers arrive), then the transaction review with its disclosures. Continue opens the signing
 * dialog, which builds a fresh transaction (never these quotes) and simulates it again on Sign. Mount with a new key per review.
 */
export function ReviewDialog({
  open,
  onOpenChange,
  row,
  page,
  amountUsd,
  leverage,
  slippageBps,
  onContinue,
  onAgain,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The market as the page shows it. */
  row: SpotRow;
  /** The page's last good data: checked instead when the fresh fetch fails. */
  page: EarnData;
  amountUsd: number;
  leverage: number;
  slippageBps: number;
  /** Everything checked and confirmed: open the signing dialog. */
  onContinue: () => void;
  /** Run every check again. */
  onAgain: () => void;
}) {
  const ids = useId();
  const [stage, setStage] = useState<"checks" | "transaction">("checks");
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (stage === "transaction") headingRef.current?.focus();
  }, [stage]);

  // Fresh inputs: this component mounts per review, so each request runs now.
  const earn = useJson("/api/earn", parseEarnData);
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const activation = usePhoenixActivation();
  const balances = useWalletBalances(publicKey);
  const collateral = useJson(wallet ? `/api/phoenix/collateral?wallet=${wallet}` : null, parseCollateral);
  const quotable = amountUsd <= MAX_QUOTE_USD;
  const quote = useJson(quotable ? `/api/quote?symbol=${encodeURIComponent(row.symbol)}&amountUsd=${Math.round(amountUsd)}` : null, parseQuote);
  const now = useNow(page.fetchedAt);

  const data = earn.status === "ready" ? earn.data : page;
  const fresh = data.rows.find((r) => r.key === row.key) ?? null;
  const r = fresh ?? row;
  const p = plan(r, { amountUsd, holdDays: EXAMPLE_HOLD_DAYS, leverage });

  const market = marketReviewChecks({
    fetch: earn.status === "ready" ? "ready" : earn.status === "error" ? "error" : "checking",
    row: fresh,
    lines: checkLinesFor(r, checksFor(r, amountUsd)),
    freshness: freshnessBySource(data.freshness, now),
  });

  const q = quote.status === "ready" ? quote.data : null;
  const execution = executionReviewChecks({
    nowMs: now,
    symbol: row.asset.symbol,
    amountUsd,
    leverage,
    marketMax: p.marketMax,
    limitsKnown: r.leverageLimits !== null,
    markPriceUsd: r.markPriceUsd,
    hourlyRate: r.hourlyRate,
    wallet: wallet !== null,
    activation,
    quote: q ? { status: "ready", ...q } : !quotable || quote.status === "error" ? { status: "error" } : { status: "checking" },
    balances: !wallet ? { status: "idle" } : balances.status === "loading" ? { status: "checking" } : balances,
    collateral:
      collateral.status === "ready"
        ? { status: "ready", ...collateral.data }
        : collateral.status === "error"
          ? { status: "error" }
          : wallet
            ? { status: "checking" }
            : { status: "idle" },
    slippageBps,
  });
  const verdict = reviewVerdict([...market, ...execution]);

  const warningKey = verdict.state === "acknowledge" ? verdict.warnings.map((w) => w.key).join() : "";
  const [acked, setAcked] = useState<string | null>(null);
  const warningsAcked = verdict.state === "acknowledge" && acked === warningKey;
  const canContinue = verdict.state === "clear" || warningsAcked;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto p-5 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review hedge: {row.asset.symbol}</DialogTitle>
          <DialogDescription>
            {formatUsd(amountUsd)} per leg at {formatLeverage(leverage)} · USDC margin
          </DialogDescription>
        </DialogHeader>

        {stage === "checks" ? (
          <>
            <CheckSection title="CoinGecko market checks" note="Fresh data at this size" checks={market} />
            <CheckSection title="Execution checks" note="Jupiter, Phoenix and Solana, for your wallet" checks={execution} />

            <div aria-live="polite" className="flex flex-col gap-2 text-sm">
              {verdict.state === "checking" && <p className="text-muted-foreground">Waiting for the remaining checks…</p>}
              {verdict.state === "blocked" && (
                <div role="alert" className="flex flex-col gap-1 rounded-md border border-destructive/40 p-3">
                  <p className="font-semibold">This hedge can&apos;t be opened right now.</p>
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {verdict.failed.map((c) => (
                      <li key={c.key}>
                        {c.label}: {c.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {verdict.state === "acknowledge" && (
                <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-md border border-warning/50 bg-warning-bg p-3">
                  <input
                    type="checkbox"
                    checked={warningsAcked}
                    onChange={(e) => setAcked(e.target.checked ? warningKey : null)}
                    className="mt-0.5 size-5 shrink-0 accent-primary"
                  />
                  <span>
                    I&apos;ve read the {verdict.warnings.length === 1 ? "warning" : `${verdict.warnings.length} warnings`} above (
                    {verdict.warnings.map((w) => w.label).join(", ")}) and want to continue
                  </span>
                </label>
              )}
              {verdict.state === "clear" && <p className="font-medium text-positive">Every check that can run now passed</p>}
            </div>

            <DialogFooter className="-mx-5 -mb-5 p-4">
              <DialogClose render={<Button variant="outline" className="h-11" />}>Cancel</DialogClose>
              {verdict.state === "blocked" ? (
                <Button className="h-11" onClick={onAgain}>
                  Check again
                </Button>
              ) : (
                <Button className="h-11" disabled={!canContinue} onClick={() => setStage("transaction")}>
                  Continue
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <TransactionReview
            headingRef={headingRef}
            titleId={`${ids}-tx`}
            row={r}
            amountUsd={amountUsd}
            leverage={leverage}
            slippageBps={slippageBps}
            quote={q}
            idleMarginUsd={collateral.status === "ready" ? collateral.data.idleMarginUsd : null}
            onBack={() => setStage("checks")}
            onContinue={onContinue}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CheckSection({ title, note, checks }: { title: string; note: string; checks: readonly ReviewCheck[] }) {
  const ids = useId();
  return (
    <section aria-labelledby={`${ids}-title`} className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 id={`${ids}-title`} className="text-sm font-semibold">
          {title}
        </h3>
        <p className="text-xs text-muted-foreground">{note}</p>
      </div>
      <ul className="flex flex-col divide-y">
        {checks.map((c) => {
          const s = STATUS[c.status];
          const Icon = s.icon;
          return (
            // A new state remounts the line, so each result fades in as its answer lands.
            <li key={`${c.key}:${c.status}`} className="flex gap-2.5 py-2 text-sm duration-200 animate-in fade-in slide-in-from-top-1">
              <span className={cn("mt-0.5 shrink-0", s.tone)}>
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="font-medium">{c.label}</span>
                  <span className={cn("text-xs font-medium", s.tone)}>{s.word}</span>
                </span>
                <span className="text-[13px] text-pretty text-muted-foreground">{c.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TransactionReview({
  headingRef,
  titleId,
  row,
  amountUsd,
  leverage,
  slippageBps,
  quote,
  idleMarginUsd,
  onBack,
  onContinue,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  titleId: string;
  row: SpotRow;
  amountUsd: number;
  leverage: number;
  slippageBps: number;
  quote: { priceImpactPct: number | null; tokensOut: string; decimals: number } | null;
  idleMarginUsd: number | null;
  onBack: () => void;
  onContinue: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const symbol = row.asset.symbol;
  const p = plan(row, { amountUsd, holdDays: EXAMPLE_HOLD_DAYS, leverage });
  const fees = ticketFees(row, amountUsd, leverage, quote?.priceImpactPct ?? null, idleMarginUsd);
  const tokens = quote ? formatTokenUsd(sumTokenUnits([quote.tokensOut], quote.decimals), symbol, amountUsd) : `${symbol} (quoted when built)`;

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4 duration-200 animate-in fade-in slide-in-from-right-2">
      <h3 id={titleId} ref={headingRef} tabIndex={-1} className="text-base font-semibold outline-none">
        Transaction review
      </h3>
      <ol className="flex flex-col gap-2 text-sm">
        <li className="rounded-md border p-3">
          <span className="text-xs font-semibold text-muted-foreground">Leg 1 · Jupiter</span>
          <p className="font-medium tabular-nums">
            Buy ≈ {tokens} for ≈ {formatUsd(amountUsd)} USDC
          </p>
          <p className="text-xs text-muted-foreground">The same dollar size as the short.</p>
        </li>
        <li className="rounded-md border p-3">
          <span className="text-xs font-semibold text-muted-foreground">Leg 2 · Phoenix</span>
          <p className="font-medium tabular-nums">
            Short ≈ {tokens} at {formatLeverage(leverage)}, {formatUsd(fees.marginUsd)} USDC margin
          </p>
          <p className="text-xs text-muted-foreground">Whole lots, rounded down. Fills completely or not at all.</p>
        </li>
      </ol>

      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Total capital</dt>
        <dd className="text-right font-medium tabular-nums">{formatUsd(fees.capitalUsd)}</dd>
        <dt className="text-muted-foreground">From your wallet</dt>
        <dd className="text-right tabular-nums">{formatUsd(fees.walletNeededUsd)} USDC</dd>
        <dt className="text-muted-foreground">Estimated trading fees (in and out)</dt>
        <dd className="text-right tabular-nums">{formatUsdFine(fees.feesUsd)}</dd>
        <dt className="text-muted-foreground">Slippage tolerance</dt>
        <dd className="text-right tabular-nums">{formatPercent(slippageBps / 10_000, { decimals: 2 })}</dd>
        <dt className="text-muted-foreground">Liquidation price</dt>
        <dd className="text-right tabular-nums">
          {p.liquidation ? `${formatUsd(p.liquidation.priceUsd)} (+${formatPercent(p.liquidation.rise, { decimals: 0 })})` : "Unknown: Phoenix doesn't publish it"}
        </dd>
        <dt className="text-muted-foreground">Network fee</dt>
        <dd className="text-right">In SOL, shown before you sign</dd>
      </dl>

      <div className="flex flex-col gap-1.5 rounded-md bg-muted p-3 text-sm text-pretty">
        <p className="font-semibold">{ATOMIC_NOTE}</p>
        <ul className="list-disc pl-5 text-[13px] text-muted-foreground">
          <li>When you sign, FundFlow gets a fresh quote and tests the transaction again. Your wallet opens only if that test passes.</li>
          <li>{NETWORK_FEE_NOTE}</li>
          <li>Funding can turn negative. Then the short pays instead of earning.</li>
          <li>
            {p.liquidation
              ? `A rise to about ${formatUsd(p.liquidation.priceUsd)} liquidates the short at ${formatLeverage(leverage)}.`
              : "The short can be liquidated if the price rises far enough."}
          </li>
        </ul>
      </div>

      <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm font-medium">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5 size-5 shrink-0 accent-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <span id={`${titleId}-consent`}>I&apos;ve reviewed the transaction and its risks</span>
      </label>

      <DialogFooter className="-mx-5 -mb-5 p-4 sm:flex-wrap">
        <Button variant="outline" className="h-11" onClick={onBack}>
          Back
        </Button>
        <Button className="h-11" disabled={!confirmed} aria-describedby={confirmed ? undefined : `${titleId}-consent`} onClick={onContinue}>
          Continue
        </Button>
        <p className="basis-full text-xs text-pretty text-muted-foreground max-sm:order-first sm:order-last sm:text-right">{TRUST_NOTE}</p>
      </DialogFooter>
    </section>
  );
}
