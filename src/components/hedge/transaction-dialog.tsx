"use client";

import { useCallback, useEffect, useReducer, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { cn } from "cn";

import { logHedgeAttempt } from "@/components/hedge/attempt-log";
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
import {
  hedgeFlow,
  isExpiredSendError,
  isWalletRejection,
  parseHedgeResponse,
  parseSimulationCheck,
  solscanTransactionUrl,
  type Built,
  type HedgeFlowEvent,
  type HedgeFlowName,
  type HedgeFlowState,
  QUOTE_TTL_MS,
  WALLET_MAX_MS,
} from "@/lib/hedge-flow";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";

const RECORD_TRIES = 10;
const RECORD_GAP_MS = 3_000;
/** /api/hedge's limit on excluded Jupiter DEX labels. */
const MAX_EXCLUDED_DEXES = 8;

/**
 * Records a landed one-click transaction in FundFlow's history; /api/hedges
 * answers 202 until the RPC and Phoenix's trade history both show it.
 */
async function recordHedge(signature: string): Promise<boolean> {
  for (let i = 0; i < RECORD_TRIES; i++) {
    const res = await fetch("/api/hedges", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signature }),
    }).catch(() => null);
    if (res?.ok && res.status === 200) return true;
    if (res && res.status !== 202 && res.status !== 429 && res.status !== 502) return false;
    await new Promise((resolve) => setTimeout(resolve, RECORD_GAP_MS));
  }
  return false;
}

/**
 * One one-click transaction, opening or closing a hedge: live quote and checks
 * on the server → preview → one wallet signature → send through /api/rpc →
 * confirm → record. `endpoint` builds it from `{ wallet, ...body }`.
 */
export function TransactionDialog<Q>({
  flow,
  title,
  description,
  open,
  onOpenChange,
  endpoint,
  body,
  preview,
  done,
  onRecorded,
  header,
  unavailable,
  canSign = true,
  blockedActions,
  checkWith,
  className,
}: {
  /** Which transaction this is, for the last check and the attempt log. */
  flow: HedgeFlowName;
  title: string;
  description: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint: string;
  body: Record<string, unknown>;
  preview: (build: Built<Q>) => React.ReactNode;
  done: React.ReactNode;
  onRecorded?: () => void;
  /** Shown above the flow at every step: choices that change `body` re-quote. */
  header?: (step: HedgeFlowState<Q>["step"], build: Built<Q> | null) => React.ReactNode;
  /** False while a confirmation the preview asks for isn't ticked yet: Sign stays off. */
  canSign?: boolean;
  /** Extra ways out of a refusal, by the server's kind ("leverage", "leverageChanged"…). */
  blockedActions?: (kind: string) => React.ReactNode;
  /** Sent with the last check so it can re-check live limits (/api/hedge/simulate's `hedge`). */
  checkWith?: Record<string, unknown>;
  /** Why this request can't be quoted or signed right now (a margin that isn't open yet, say): shown instead of the flow. */
  unavailable?: string | null;
  className?: string;
}) {
  const [state, dispatch] = useReducer(hedgeFlow<Q>, { step: "quoting" });
  const busy = state.step === "signing" || state.step === "confirming";
  // Jupiter DEXes whose pool failed this session's last check; later builds route around them. Cleared on close.
  const [excludeDexes, setExcludeDexes] = useState<string[]>([]);
  if (!open && excludeDexes.length > 0) setExcludeDexes([]);
  const excludeDex = useCallback(
    (label: string) => setExcludeDexes((list) => (list.includes(label) || list.length >= MAX_EXCLUDED_DEXES ? list : [...list, label])),
    []
  );
  // A new request (another margin, say) drops the quote on screen for a fresh one.
  const bodyKey = JSON.stringify(body);
  const [quotedFor, setQuotedFor] = useState(bodyKey);
  if (quotedFor !== bodyKey) {
    setQuotedFor(bodyKey);
    dispatch({ type: "requote" });
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // The wallet prompt and the confirmation can't be walked away from mid-way.
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent showCloseButton={false} className={cn("max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto p-5 sm:max-w-md", className)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open && header?.(state.step, "build" in state ? state.build : null)}
        {open && unavailable && (
          <>
            <p role="status" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
              {unavailable}
            </p>
            <Footer />
          </>
        )}
        {open && !unavailable && (
          <Steps
            flow={flow}
            excludeDexes={excludeDexes}
            onExcludeDex={excludeDex}
            endpoint={endpoint}
            body={body}
            state={state}
            dispatch={dispatch}
            preview={preview}
            done={done}
            onRecorded={onRecorded}
            canSign={canSign}
            blockedActions={blockedActions}
            checkWith={checkWith}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Steps<Q>({
  flow,
  excludeDexes,
  onExcludeDex,
  endpoint,
  body,
  state,
  dispatch,
  preview,
  done,
  onRecorded,
  canSign,
  blockedActions,
  checkWith,
}: {
  flow: HedgeFlowName;
  excludeDexes: string[];
  onExcludeDex: (label: string) => void;
  canSign: boolean;
  checkWith?: Record<string, unknown>;
  blockedActions?: (kind: string) => React.ReactNode;
  endpoint: string;
  body: Record<string, unknown>;
  state: HedgeFlowState<Q>;
  dispatch: (event: HedgeFlowEvent<Q>) => void;
  preview: (build: Built<Q>) => React.ReactNode;
  done: React.ReactNode;
  onRecorded?: () => void;
}) {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const request = JSON.stringify({ wallet, ...body, ...(excludeDexes.length > 0 ? { excludeDexes } : {}) });
  const extra = JSON.stringify(checkWith ?? {});
  // The last check's own refusal kind ("leverageChanged"), which the flow files under "simulation".
  const [checkKind, setCheckKind] = useState<string | null>(null);

  // Quote: build and check the transaction on the server. Sign builds it once
  // more (fresh quote, Phoenix data and blockhash) before the last check.
  useEffect(() => {
    if ((state.step !== "quoting" && state.step !== "refreshing") || !wallet) return;
    const controller = new AbortController();
    fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: request, signal: controller.signal })
      .then(async (res) => {
        if (res.status === 429) return dispatch({ type: "quoteFailed", message: "Too many quotes in a minute. Wait a moment and try again." });
        const result = parseHedgeResponse<Q>(await res.json().catch(() => null));
        dispatch(result ? { type: "quoted", result } : { type: "quoteFailed", message: "Couldn't build the transaction right now. Try again in a moment." });
      })
      .catch(() => {
        if (!controller.signal.aborted) dispatch({ type: "quoteFailed", message: "Couldn't reach FundFlow. Check your connection and try again." });
      });
    return () => controller.abort();
  }, [state, wallet, endpoint, request, dispatch]);

  // An open preview re-quotes on its own when its quote expires.
  useEffect(() => {
    if (state.step !== "preview") return;
    const timer = setTimeout(() => dispatch({ type: "expired" }), Math.max(0, state.build.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [state, dispatch]);

  // Last check: simulate the exact transaction (sigVerify off, its own
  // blockhash). Only a passing simulation opens the wallet.
  useEffect(() => {
    if (state.step !== "checking") return;
    const controller = new AbortController();
    fetch("/api/hedge/simulate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        transaction: state.build.transaction,
        legs: state.build.legs,
        flow,
        quotedAt: state.build.quotedAt,
        ...JSON.parse(extra),
      }),
      signal: controller.signal,
    })
      .then(async (res) => {
        const json: unknown = await res.json().catch(() => null);
        const verdict = parseSimulationCheck(json);
        const kind = typeof json === "object" && json !== null && "kind" in json && typeof json.kind === "string" ? json.kind : null;
        setCheckKind(verdict && !verdict.ok ? kind : null);
        if (!verdict) {
          return dispatch({ type: "checkFailed", expired: false, reason: "other", message: `Couldn't check the transaction one last time.` });
        }
        if (verdict.ok) return dispatch({ type: "checked" });
        dispatch({ type: "checkFailed", ...verdict });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          dispatch({ type: "checkFailed", expired: false, reason: "other", message: "Couldn't reach FundFlow to check the transaction." });
        }
      });
    return () => controller.abort();
  }, [state, dispatch, extra, flow]);

  // A pool that failed the route (at the last check or in the build's own
  // simulation): Try again, and every later build here, routes around it.
  useEffect(() => {
    if (state.step === "blocked" && state.reason === "routeFailed" && state.excludeDex) onExcludeDex(state.excludeDex);
  }, [state, onExcludeDex]);

  // Sign once in the wallet (signTransaction only), then send it ourselves
  // through /api/rpc with preflight on.
  useEffect(() => {
    if (state.step !== "signing") return;
    let stale = false;
    (async () => {
      const { build } = state;
      const log = (event: Parameters<typeof logHedgeAttempt>[0]["event"], extra?: { signature?: string; error?: unknown }) =>
        logHedgeAttempt({ flow, event, build, ...extra });
      if (!signTransaction) {
        log("sendFailed", { error: "wallet can't signTransaction" });
        return dispatch({ type: "sendFailed", message: "This wallet can't sign transactions here." });
      }
      let signed;
      const openedAt = Date.now();
      log("walletOpened");
      try {
        signed = await signTransaction(transactionFromBase64(build.transaction));
      } catch (error) {
        if (stale) return;
        if (isWalletRejection(error)) {
          log("rejected");
          return dispatch({ type: "rejected" });
        }
        log("sendFailed", { error });
        return dispatch({ type: "sendFailed", message: `Your wallet couldn't sign: ${error instanceof Error ? error.message : "unknown error"}. Nothing was sent.` });
      }
      if (stale) return;
      log("signed");
      // A signature that sat in the wallet too long carries a stale quote: don't send it.
      const now = Date.now();
      if (now - openedAt > WALLET_MAX_MS || now > build.expiresAt + QUOTE_TTL_MS) {
        log("signedTooLate");
        return dispatch({ type: "signedTooLate" });
      }
      try {
        const signature = await connection.sendRawTransaction(signed.serialize(), {
          skipPreflight: false,
          preflightCommitment: "confirmed",
          maxRetries: 3,
        });
        log("sent", { signature });
        if (!stale) dispatch({ type: "sent", signature });
      } catch (error) {
        if (stale) return;
        if (isExpiredSendError(error)) {
          log("sendExpired", { error });
          return dispatch({ type: "sendExpired" });
        }
        log("sendFailed", { error });
        dispatch({ type: "sendFailed", message: "Solana refused the transaction, so nothing was sent. Try again." });
      }
    })();
    return () => {
      stale = true;
    };
  }, [state, signTransaction, connection, dispatch, flow]);

  // Wait for it to land, then record it.
  useEffect(() => {
    if (state.step !== "confirming") return;
    const controller = new AbortController();
    const { signature, build } = state;
    waitForConfirmation(connection, signature, Number(build.lastValidBlockHeight), controller.signal)
      .then((outcome) => {
        logHedgeAttempt({ flow, event: outcome === "expired" ? "sendExpired" : outcome, build, signature });
        if (outcome === "expired") return dispatch({ type: "sendExpired" });
        dispatch({ type: outcome });
        if (outcome === "landed") void recordHedge(signature).then((saved) => saved && onRecorded?.());
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [state, connection, dispatch, onRecorded, flow]);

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
          {preview(state.build)}
          {state.notice && <Status notice={state.notice} />}
          <Footer>
            <Button className="h-11" disabled={!canSign} onClick={() => dispatch({ type: "sign" })}>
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
            {blockedActions?.(state.kind === "simulation" ? (checkKind ?? state.kind) : state.kind)}
            {state.kind === "notActivated" ? (
              <ExternalButton href={PHOENIX_ACTIVATE_URL}>Activate on Phoenix</ExternalButton>
            ) : state.kind === "unavailable" ? null : (
              <Button className="h-11" onClick={() => dispatch({ type: "requote" })}>
                Try again
              </Button>
            )}
          </Footer>
        </>
      );
    case "refreshing":
      return (
        <>
          <Status>Getting a fresh quote before your wallet opens…</Status>
          <Footer />
        </>
      );
    case "checking":
      return (
        <>
          <Status>Checking the transaction once more before your wallet opens…</Status>
          <Footer />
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
            {done}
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

/** A labelled leg of the transaction in the preview. */
export function Leg({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-muted-foreground">{term}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

export function Sub({ children }: { children: React.ReactNode }) {
  return <span className="block text-xs font-normal text-muted-foreground">{children}</span>;
}

export function Row({ term, children }: { term: string; children: React.ReactNode }) {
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
