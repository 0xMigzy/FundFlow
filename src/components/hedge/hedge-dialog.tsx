"use client";

import { useEffect, useReducer } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { transactionFromBase64, waitForConfirmation } from "@/components/hedge/send";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { HedgeBuild } from "@/lib/hedge";
import {
  hedgeFlow,
  isExpiredSendError,
  isWalletRejection,
  parseHedgeResponse,
  solscanTransactionUrl,
  type HedgeFlowEvent,
  type HedgeFlowState,
} from "@/lib/hedge-flow";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  formatBps,
  formatDecimalDays,
  formatPercent,
  formatTokenAmount,
  formatUnits,
  formatUsd,
  netApr,
  sumTokenUnits,
  valueUsd,
} from "@/lib/math";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS } from "@/lib/venues";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;

type Built = Extract<HedgeBuild, { ok: true }>;

/** One-click hedge: live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  amountUsd: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [state, dispatch] = useReducer(hedgeFlow, { step: "quoting" });
  const busy = state.step === "signing" || state.step === "confirming";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // The wallet prompt and the confirmation can't be walked away from mid-way.
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent showCloseButton={false} className="gap-4 p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Hedge {row.asset.symbol} in one transaction</DialogTitle>
          <DialogDescription>
            Buy on Jupiter and short on Phoenix together. If either leg can&apos;t go through, neither does.
          </DialogDescription>
        </DialogHeader>
        {open && <HedgeSteps row={row} amountUsd={amountUsd} state={state} dispatch={dispatch} />}
      </DialogContent>
    </Dialog>
  );
}

function HedgeSteps({
  row,
  amountUsd,
  state,
  dispatch,
}: {
  row: SpotRow;
  amountUsd: number;
  state: HedgeFlowState;
  dispatch: (event: HedgeFlowEvent) => void;
}) {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;

  // Quote: build and check the transaction on the server.
  useEffect(() => {
    if (state.step !== "quoting" || !wallet) return;
    const controller = new AbortController();
    fetch("/api/hedge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet, symbol: row.symbol, amountUsd }),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.status === 429) return dispatch({ type: "quoteFailed", message: "Too many quotes in a minute. Wait a moment and try again." });
        const result = parseHedgeResponse(await res.json().catch(() => null));
        dispatch(result ? { type: "quoted", result } : { type: "quoteFailed", message: "Couldn't build the hedge right now. Try again in a moment." });
      })
      .catch(() => {
        if (!controller.signal.aborted) dispatch({ type: "quoteFailed", message: "Couldn't reach FundFlow. Check your connection and try again." });
      });
    return () => controller.abort();
  }, [state, wallet, row.symbol, amountUsd, dispatch]);

  // An open preview re-quotes on its own when its quote expires.
  useEffect(() => {
    if (state.step !== "preview") return;
    const timer = setTimeout(() => dispatch({ type: "expired" }), Math.max(0, state.build.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [state, dispatch]);

  // Sign once in the wallet, then send through /api/rpc.
  useEffect(() => {
    if (state.step !== "signing") return;
    let stale = false;
    (async () => {
      if (!signTransaction) return dispatch({ type: "sendFailed", message: "This wallet can't sign transactions here." });
      let signed;
      try {
        signed = await signTransaction(transactionFromBase64(state.build.transaction));
      } catch (error) {
        if (stale) return;
        if (isWalletRejection(error)) return dispatch({ type: "rejected" });
        return dispatch({ type: "sendFailed", message: `Your wallet couldn't sign: ${error instanceof Error ? error.message : "unknown error"}. Nothing was sent.` });
      }
      try {
        const signature = await connection.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed", maxRetries: 3 });
        if (!stale) dispatch({ type: "sent", signature });
      } catch (error) {
        if (stale) return;
        if (isExpiredSendError(error)) return dispatch({ type: "sendExpired" });
        dispatch({ type: "sendFailed", message: "Solana refused the transaction, so nothing was sent. Try again." });
      }
    })();
    return () => {
      stale = true;
    };
  }, [state, signTransaction, connection, dispatch]);

  // Wait for it to land, then record it.
  useEffect(() => {
    if (state.step !== "confirming") return;
    const controller = new AbortController();
    const { signature, build } = state;
    waitForConfirmation(connection, signature, Number(build.lastValidBlockHeight), controller.signal)
      .then((outcome) => {
        if (outcome === "expired") return dispatch({ type: "sendExpired" });
        void fetch("/api/trades", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ signature, symbol: row.symbol, sizeUsd: amountUsd }),
        }).catch(() => undefined);
        dispatch({ type: outcome });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [state, connection, row.symbol, amountUsd, dispatch]);

  switch (state.step) {
    case "quoting":
      return (
        <>
          <Status notice={state.notice}>Getting a live quote and checking the transaction…</Status>
          <Footer />
        </>
      );
    case "preview":
      return (
        <>
          <Preview row={row} build={state.build} />
          {state.notice && <Status notice={state.notice} />}
          <Footer>
            <Button className="h-11" onClick={() => dispatch({ type: "sign" })}>
              Sign in wallet
            </Button>
          </Footer>
        </>
      );
    case "blocked":
      return (
        <>
          <p role="alert" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
            {state.message}
          </p>
          <Footer>
            {state.kind === "notActivated" ? (
              <ExternalButton href={PHOENIX_ACTIVATE_URL}>Activate on Phoenix</ExternalButton>
            ) : (
              <Button className="h-11" onClick={() => dispatch({ type: "requote" })}>
                Try again
              </Button>
            )}
          </Footer>
        </>
      );
    case "signing":
      return <Status>Approve the transaction in your wallet…</Status>;
    case "confirming":
      return (
        <>
          <Status>Sent. Waiting for Solana to confirm…</Status>
          <ExternalButton href={solscanTransactionUrl(state.signature)} variant="outline">
            View on Solscan
          </ExternalButton>
        </>
      );
    case "done":
      return (
        <>
          <p role="status" className="font-medium text-positive">
            Done: you bought {row.asset.symbol} on Jupiter and shorted it on Phoenix.
          </p>
          <Footer close="Close">
            <ExternalButton href={solscanTransactionUrl(state.signature)}>View on Solscan</ExternalButton>
          </Footer>
        </>
      );
    case "failed":
      return (
        <>
          <p role="alert" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
            {state.message}
          </p>
          <Footer>
            {state.signature && (
              <ExternalButton href={solscanTransactionUrl(state.signature)} variant="outline">
                View on Solscan
              </ExternalButton>
            )}
            <Button className="h-11" onClick={() => dispatch({ type: "requote" })}>
              Try again
            </Button>
          </Footer>
        </>
      );
  }
}

function Preview({ row, build }: { row: SpotRow; build: Built }) {
  const { quote } = build;
  const { amountUsd } = quote;
  const symbol = row.asset.symbol;
  const tokens = sumTokenUnits([quote.spot.tokensOut], quote.spot.decimals);
  const minTokens = sumTokenUnits([quote.spot.minTokensOut], quote.spot.decimals);
  const feesUsd = bpsOfUsd(amountUsd, row.feesBps);
  const dailyUsd = dailyFundingUsd(amountUsd, row.hourlyRate);
  const days = breakEvenDays(feesUsd, dailyUsd);
  const apr = netApr({ amountUsd, hourlyRate: row.hourlyRate, feesUsd, holdDays: HOLD_DAYS });
  const shortUsd = valueUsd(Number(quote.short.baseUnits), quote.short.markPriceUsd);

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5 rounded-lg border p-3">
        <Leg term="Buy on Jupiter">
          ≈ {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {symbol} for {formatUsd(amountUsd)} USDC
          <Sub>
            At least {formatTokenAmount(minTokens, TOKEN_DECIMALS_SHOWN)} {symbol}, or nothing happens.
          </Sub>
        </Leg>
        <Leg term="Short on Phoenix">
          {quote.short.baseUnits} {symbol} ≈ {formatUsd(shortUsd)} at {formatUsd(quote.short.markPriceUsd)}
          <Sub>Fills completely at {formatUsd(quote.short.priceLimitUsd)} or better, or nothing happens.</Sub>
        </Leg>
        <Leg term="Margin on Phoenix">{formatUsd(amountUsd)} USDC deposited for the short</Leg>
      </dl>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You spend">
          {formatUnits(BigInt(quote.usdcUnits), USDC_DECIMALS)} USDC + {formatUnits(BigInt(quote.networkFeeLamports), SOL_DECIMALS)} SOL network fee
        </Row>
        <Row term="You earn">≈ {formatUsd(dailyUsd)} a day while funding stays at {formatPercent(row.apr, { signed: true })}</Row>
        <Row term="Fees">
          ≈ {formatUsd(feesUsd)} ({formatBps(row.feesBps)}) to get in and out
        </Row>
        <Row term="Fees paid back in">{days === null ? "Never at today's rate" : formatDecimalDays(days)}</Row>
        <Row term={`Net APR (${HOLD_DAYS}d)`}>
          <span className={cn("font-mono font-semibold", apr < 0 ? "text-destructive" : "text-positive")}>
            {formatPercent(apr, { signed: true })}
          </span>
        </Row>
        <Row term="Risk">
          <GradeBadge state={row} />
        </Row>
      </dl>

      {row.flags.includes("marketClosed") && (
        <p role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">US market closed.</b> {symbol}&apos;s price can jump when trading opens, and the
          token and the perp can drift apart until then.
        </p>
      )}
    </div>
  );
}

function Leg({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-muted-foreground">{term}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function Sub({ children }: { children: React.ReactNode }) {
  return <span className="block text-xs font-normal text-muted-foreground">{children}</span>;
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="text-right">{children}</dd>
    </>
  );
}

function Status({ children, notice }: { children?: React.ReactNode; notice?: string }) {
  return (
    <div role="status" className="flex flex-col gap-1">
      {notice && <p className="font-medium">{notice}</p>}
      {children && <p className="text-muted-foreground">{children}</p>}
    </div>
  );
}

function Footer({ children, close = "Cancel" }: { children?: React.ReactNode; close?: string }) {
  return (
    <DialogFooter className="-mx-5 -mb-5 p-4">
      <DialogClose render={<Button variant="outline" className="h-11" />}>{close}</DialogClose>
      {children}
    </DialogFooter>
  );
}

function ExternalButton({
  href,
  children,
  variant = "default",
}: {
  href: string;
  children: React.ReactNode;
  variant?: "default" | "outline";
}) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant }), "h-11")}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}
