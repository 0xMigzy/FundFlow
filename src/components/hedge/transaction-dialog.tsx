"use client";

import { useEffect, useReducer, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { cn } from "cn";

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
  type HedgeFlowState,
} from "@/lib/hedge-flow";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";

const RECORD_TRIES = 10;
const RECORD_GAP_MS = 3_000;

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
  const request = JSON.stringify({ wallet, ...body });
  const extra = JSON.stringify(checkWith ?? {});
  // The last check's own refusal kind ("leverageChanged"), which the flow files under "simulation".
  const [checkKind, setCheckKind] = useState<string | null>(null);

  // Quote: build and check the transaction on the server.
  useEffect(() => {
    if (state.step !== "quoting" || !wallet) return;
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
      body: JSON.stringify({ transaction: state.build.transaction, legs: state.build.legs, ...JSON.parse(extra) }),
      signal: controller.signal,
    })
      .then(async (res) => {
        const json: unknown = await res.json().catch(() => null);
        const verdict = parseSimulationCheck(json);
        const kind = typeof json === "object" && json !== null && "kind" in json && typeof json.kind === "string" ? json.kind : null;
        setCheckKind(verdict && !verdict.ok ? kind : null);
        if (!verdict) {
          return dispatch({ type: "checkFailed", expired: false, message: `Couldn't check the transaction one last time.` });
        }
        dispatch(verdict.ok ? { type: "checked" } : { type: "checkFailed", expired: verdict.expired, message: verdict.message });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          dispatch({ type: "checkFailed", expired: false, message: "Couldn't reach FundFlow to check the transaction." });
        }
      });
    return () => controller.abort();
  }, [state, dispatch, extra]);

  // Sign once in the wallet (signTransaction only), then send it ourselves
  // through /api/rpc with preflight on.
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
        const signature = await connection.sendRawTransaction(signed.serialize(), {
          skipPreflight: false,
          preflightCommitment: "confirmed",
          maxRetries: 3,
        });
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
        dispatch({ type: outcome });
        if (outcome === "landed") void recordHedge(signature).then((saved) => saved && onRecorded?.());
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [state, connection, dispatch, onRecorded]);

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
