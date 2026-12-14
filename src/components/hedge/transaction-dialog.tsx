"use client";

import { useEffect, useEffectEvent, useReducer, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { ChevronDown, CircleCheck } from "lucide-react";
import { cn } from "cn";

import { logHedgeAttempt, type HedgeAttemptEvent } from "@/components/hedge/attempt-log";
import { signatureOf, transactionFromBase64, waitForConfirmation } from "@/components/hedge/send";
import { RemoteLogo } from "@/components/remote-logo";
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
  ATOMIC_NOTE,
  buildRequest,
  checkRequest,
  hedgeFlow,
  isExpiredSendError,
  isPreflightRefusal,
  isWalletRejection,
  NETWORK_FEE_NOTE,
  parseBuildResponse,
  parseSimulationCheck,
  recordRequest,
  signedTooLate,
  solscanTransactionUrl,
  startFlow,
  type FlowBuild,
  type FlowEvent,
  type FlowName,
  type FlowParams,
  type FlowState,
} from "@/lib/hedge-flow";
import { formatInteger, formatUnits, HEDGE_TARGET_BYTES, MAX_TRANSACTION_BYTES } from "@/lib/math";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";

const RECORD_TRIES = 10;
const RECORD_GAP_MS = 3_000;
const SOL_DECIMALS = 9;

export const sol = (lamports: number) => `${formatUnits(BigInt(lamports), SOL_DECIMALS)} SOL`;

const PREFLIGHT_REFUSED = "Solana refused the transaction in its final check, so nothing was sent.";

/**
 * Tells FundFlow about the landed transaction; /api/hedges reads it from the
 * chain and answers 202 until the RPC (and Phoenix, for a trade) shows it.
 */
async function record(body: Record<string, unknown>, signal: AbortSignal): Promise<boolean> {
  for (let i = 0; i < RECORD_TRIES && !signal.aborted; i++) {
    const res = await fetch("/api/hedges", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }).catch(() => null);
    if (res?.status === 200) return true;
    if (res && res.status !== 202 && res.status !== 429 && res.status !== 502) return false;
    await new Promise((resolve) => setTimeout(resolve, RECORD_GAP_MS));
  }
  return false;
}

/** "Open hedge [logo] SOL": the dialog's title, the token beside the action. */
export function TokenTitle({ action, symbol, image }: { action: string; symbol: string; image?: string | null }) {
  return (
    <span className="flex items-center gap-2">
      {action}
      {image && <RemoteLogo src={image} size={22} />}
      <span>{symbol}</span>
    </span>
  );
}

/**
 * Opening or closing a hedge (both legs) or withdrawing idle margin, in ONE
 * transaction and one signature: built and checked on the server → previewed →
 * built fresh on Sign → simulated once more (only a pass opens the wallet) →
 * signed in the wallet (signTransaction only) → sent through /api/rpc with
 * preflight → confirmed on-chain → recorded.
 */
export function TransactionDialog({
  flow,
  params,
  title,
  description,
  open,
  onOpenChange,
  header,
  preview,
  signLabel,
  canSign = true,
  unavailable,
  blockedActions,
  done,
  doneActions,
  onRecorded,
  className,
}: {
  flow: FlowName;
  /** The market, size and leverage every build asks for. */
  params: FlowParams;
  title: React.ReactNode;
  description: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shown above the flow: choices that change `params` re-quote. */
  header?: (state: FlowState) => React.ReactNode;
  preview: (build: FlowBuild) => React.ReactNode;
  /** The preview's main button: "Sign and open", "Sign and close", "Withdraw". */
  signLabel: string;
  /** False while a confirmation the preview asks for isn't ticked yet: the main button stays off. */
  canSign?: boolean;
  /** Why these choices can't be quoted right now: shown instead of the flow. */
  unavailable?: string | null;
  /** Extra ways out of a refusal, by the server's kind ("leverage", "leverageChanged"…). */
  blockedActions?: (kind: string) => React.ReactNode;
  /** What the landed transaction did, from its build. */
  done: (build: FlowBuild) => React.ReactNode;
  /** Ways on from the finished flow ("View position"), beside Close. */
  doneActions?: React.ReactNode;
  /** The transaction is recorded: the page reloads what it shows. */
  onRecorded?: () => void;
  className?: string;
}) {
  const [state, dispatch] = useReducer(hedgeFlow, flow, startFlow);
  const busy = state.phase === "signing" || state.phase === "confirming" || (state.phase === "recording" && !state.stalled);
  // New choices (another size or leverage) drop the quote on screen for a fresh one.
  const paramsKey = JSON.stringify(params);
  const [quotedFor, setQuotedFor] = useState(paramsKey);
  if (quotedFor !== paramsKey) {
    setQuotedFor(paramsKey);
    dispatch({ type: "requote" });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // The wallet prompt, the confirmation and the recording can't be walked away from mid-way.
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent showCloseButton={false} className={cn("max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto p-5 sm:max-w-lg", className)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open && header?.(state)}
        {open && (
          <Flow
            state={state}
            dispatch={dispatch}
            params={params}
            preview={preview}
            signLabel={signLabel}
            canSign={canSign}
            unavailable={unavailable ?? null}
            blockedActions={blockedActions}
            done={done}
            doneActions={doneActions}
            onRecorded={onRecorded}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Flow({
  state,
  dispatch,
  params,
  preview,
  signLabel,
  canSign,
  unavailable,
  blockedActions,
  done,
  doneActions,
  onRecorded,
}: {
  state: FlowState;
  dispatch: (event: FlowEvent) => void;
  params: FlowParams;
  preview: (build: FlowBuild) => React.ReactNode;
  signLabel: string;
  canSign: boolean;
  unavailable: string | null;
  blockedActions?: (kind: string) => React.ReactNode;
  done: (build: FlowBuild) => React.ReactNode;
  doneActions?: React.ReactNode;
  onRecorded?: () => void;
}) {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const paused = unavailable !== null && (state.phase === "quoting" || state.phase === "preview" || state.phase === "blocked");
  const build = wallet && !paused ? buildRequest(state, wallet, params) : null;
  const buildKey = build ? JSON.stringify(build) : null;
  const recording = recordRequest(state);
  const recordKey = recording ? JSON.stringify(recording) : null;
  // The last check's own refusal kind ("leverageChanged"), which the flow files under "simulation".
  const [checkKind, setCheckKind] = useState<string | null>(null);
  // Builds whose transaction went to the wallet: one build is never signed or sent twice (StrictMode, a new wallet object).
  const signedBuilds = useRef(new WeakSet<FlowBuild>());
  // The build that landed, for the done screen's words.
  const [landed, setLanded] = useState<FlowBuild | null>(null);
  if (state.phase === "recording" && landed !== state.build) setLanded(state.build);

  // Build the transaction on the server; it checks and simulates it before answering.
  useEffect(() => {
    if (!buildKey) return;
    const { endpoint, body } = JSON.parse(buildKey) as { endpoint: string; body: Record<string, unknown> };
    const controller = new AbortController();
    fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal })
      .then(async (res) => {
        if (res.status === 429) return dispatch({ type: "quoteFailed", message: "Too many quotes in a minute. Wait a moment and try again." });
        const result = parseBuildResponse(state.flow, await res.json().catch(() => null));
        dispatch(result ? { type: "quoted", result } : { type: "quoteFailed", message: "Couldn't build the transaction right now. Try again in a moment." });
      })
      .catch(() => {
        if (!controller.signal.aborted) dispatch({ type: "quoteFailed", message: "Couldn't reach FundFlow. Check your connection and try again." });
      });
    return () => controller.abort();
    // `state` too: a rebuild after expiry asks again with the same body.
  }, [state, buildKey, dispatch]);

  // An open preview re-quotes on its own when its quote expires.
  useEffect(() => {
    if (state.phase !== "preview") return;
    const timer = setTimeout(() => dispatch({ type: "expired" }), Math.max(0, state.build.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [state, dispatch]);

  // Last check: simulate the exact transaction (sigVerify off, the latest blockhash, its own blockhash still valid).
  // Only a pass opens the wallet.
  useEffect(() => {
    const check = checkRequest(state);
    if (!check) return;
    const controller = new AbortController();
    fetch("/api/hedge/simulate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(check),
      signal: controller.signal,
    })
      .then(async (res) => {
        const json: unknown = await res.json().catch(() => null);
        const verdict = parseSimulationCheck(json);
        const kind = typeof json === "object" && json !== null && "kind" in json && typeof json.kind === "string" ? json.kind : null;
        setCheckKind(verdict && !verdict.ok ? kind : null);
        if (!verdict) return dispatch({ type: "checkFailed", expired: false, reason: "other", message: "Couldn't run the final check on the transaction." });
        dispatch(verdict.ok ? { type: "checked" } : { type: "checkFailed", ...verdict });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          dispatch({ type: "checkFailed", expired: false, reason: "other", message: "Couldn't reach FundFlow to check the transaction." });
        }
      });
    return () => controller.abort();
  }, [state, dispatch]);

  // Sign in the wallet (signTransaction only), then send it ourselves through /api/rpc with preflight on.
  // Not cancelled by a re-run: the flow ignores whatever no longer fits its phase, and the guard keeps it to one wallet prompt.
  useEffect(() => {
    if (state.phase !== "signing") return;
    const { build } = state;
    if (signedBuilds.current.has(build)) return;
    signedBuilds.current.add(build);
    const log = (event: HedgeAttemptEvent, extra?: { signature?: string; error?: unknown }) => logHedgeAttempt({ event, build, ...extra });
    void (async () => {
      if (!signTransaction) {
        log("sendFailed", { error: "wallet can't signTransaction" });
        return dispatch({ type: "sendFailed", message: "This wallet can't sign transactions here. Nothing was sent." });
      }
      let signed;
      const openedAt = Date.now();
      log("walletOpened");
      try {
        signed = await signTransaction(transactionFromBase64(build.transaction));
      } catch (error) {
        if (isWalletRejection(error)) {
          log("rejected");
          return dispatch({ type: "rejected" });
        }
        log("sendFailed", { error });
        return dispatch({ type: "sendFailed", message: `Your wallet couldn't sign: ${error instanceof Error ? error.message : "unknown error"}. Nothing was sent.` });
      }
      // The transaction's id, from the signed bytes: known even if the send below can't say whether it arrived.
      const signature = signatureOf(signed);
      log("signed", { signature });
      // A signature that sat in the wallet too long carries a stale quote and blockhash: build again instead.
      if (signedTooLate({ openedAt, now: Date.now(), expiresAt: build.expiresAt })) {
        log("signedTooLate");
        return dispatch({ type: "signedTooLate" });
      }
      try {
        await connection.sendRawTransaction(signed.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 });
        log("sent", { signature });
        dispatch({ type: "sent", signature });
      } catch (error) {
        if (isExpiredSendError(error)) {
          log("sendExpired", { error });
          return dispatch({ type: "sendExpired" });
        }
        if (isPreflightRefusal(error)) {
          log("sendFailed", { error });
          return dispatch({ type: "sendFailed", message: PREFLIGHT_REFUSED });
        }
        // A network or RPC error: it may have reached Solana. Its status is read on-chain before anything else.
        log("sendUncertain", { signature, error });
        dispatch({ type: "sendUncertain", signature });
      }
    })();
  }, [state, signTransaction, connection, dispatch]);

  // Wait for it to land.
  useEffect(() => {
    if (state.phase !== "confirming") return;
    const controller = new AbortController();
    const { signature, build } = state;
    waitForConfirmation(connection, signature, Number(build.lastValidBlockHeight), controller.signal)
      .then((outcome) => {
        logHedgeAttempt({ event: outcome === "expired" ? "sendExpired" : outcome, build, signature });
        dispatch({ type: outcome === "expired" ? "sendExpired" : outcome });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [state, connection, dispatch]);

  // Record it. The page reloads what it shows, whichever callback it passes now.
  const recorded = useEffectEvent(() => onRecorded?.());
  useEffect(() => {
    if (!recordKey) return;
    const controller = new AbortController();
    void record(JSON.parse(recordKey) as Record<string, unknown>, controller.signal).then((saved) => {
      if (controller.signal.aborted) return;
      if (!saved) return dispatch({ type: "recordStalled" });
      dispatch({ type: "recorded" });
      recorded();
    });
    return () => controller.abort();
  }, [recordKey, dispatch]);

  if (paused) {
    return (
      <>
        <p role="status" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
          {unavailable}
        </p>
        <Footer />
      </>
    );
  }
  switch (state.phase) {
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
          <TransactionDetails build={state.build} />
          {state.notice && <Status notice={state.notice} />}
          <Notes build={state.build} />
          <Footer note={TRUST_NOTE}>
            <Button className="h-11" disabled={!canSign} onClick={() => dispatch({ type: "sign" })}>
              {signLabel}
            </Button>
          </Footer>
        </>
      );
    case "refreshing":
      return (
        <>
          <Status notice={state.notice}>Getting a fresh quote before your wallet opens…</Status>
          <Footer />
        </>
      );
    case "checking":
      return (
        <>
          <Status>Testing the final transaction before your wallet opens…</Status>
          <Footer />
        </>
      );
    case "signing":
      return <Status>Approve the transaction in your wallet…</Status>;
    case "confirming":
      return (
        <>
          <Status>Sent. Waiting for Solana to confirm…</Status>
          <SolscanLink signature={state.signature} />
        </>
      );
    case "recording":
      return state.stalled ? (
        <>
          <p role="alert" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
            The transaction went through on Solana, but FundFlow can&apos;t see it yet. Try again in a moment.
          </p>
          <SolscanLink signature={state.signature} />
          <Footer close="Close">
            <Button className="h-11" onClick={() => dispatch({ type: "retryRecord" })}>
              Try again
            </Button>
          </Footer>
        </>
      ) : (
        <>
          <Status>Confirmed. Saving it to your Portfolio…</Status>
          <SolscanLink signature={state.signature} />
        </>
      );
    case "blocked": {
      const kind = state.kind === "simulation" ? (checkKind ?? state.kind) : state.kind;
      return (
        <>
          <p role="alert" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
            {state.message}
          </p>
          <Footer>
            {blockedActions?.(kind)}
            {kind === "notActivated" ? (
              <ExternalButton href={PHOENIX_ACTIVATE_URL}>Activate on Phoenix</ExternalButton>
            ) : kind === "unavailable" ? null : (
              <Button className="h-11" onClick={() => dispatch({ type: "requote" })}>
                Try again
              </Button>
            )}
          </Footer>
        </>
      );
    }
    case "failed":
      return (
        <>
          <p role="alert" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
            {state.message}
          </p>
          {state.signature && <SolscanLink signature={state.signature} />}
          <Footer>
            <Button className="h-11" onClick={() => dispatch({ type: "requote" })}>
              Try again
            </Button>
          </Footer>
        </>
      );
    case "done":
      return (
        <>
          <div role="status" className="flex items-start gap-3 rounded-lg border border-positive/40 bg-positive-bg px-3 py-3">
            <CircleCheck aria-hidden="true" className="size-6 shrink-0 text-positive duration-300 animate-in fade-in zoom-in-50" />
            <p className="font-medium text-pretty">{landed ? done(landed) : "Done."}</p>
          </div>
          <SolscanLink signature={state.signature} />
          <Footer close="Close">{doneActions}</Footer>
        </>
      );
  }
}

/** What one signature does, and what a failure can cost, beside the Sign button. A withdrawal or a sale alone has one leg. */
function Notes({ build }: { build: FlowBuild }) {
  const bothLegs = build.flow === "open" || (build.flow === "close" && build.quote.kind === "hedge");
  return (
    <div className="flex flex-col gap-1 text-[13px] text-muted-foreground text-pretty">
      {bothLegs && <p className="font-medium text-foreground">{ATOMIC_NOTE}</p>}
      <p>{NETWORK_FEE_NOTE}</p>
    </div>
  );
}

/** The transaction itself: signatures, size, accounts, compute, fee and route. */
function TransactionDetails({ build }: { build: FlowBuild }) {
  const q = build.quote;
  const route = "route" in q ? q.route : null;
  return (
    <details className="group rounded-md border text-[13px]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        Transaction details
        <ChevronDown aria-hidden="true" className="size-4 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-t px-3 py-2.5">
        <Row term="Wallet signatures">1</Row>
        <Row term="Size">
          {formatInteger(q.bytes)} of {formatInteger(MAX_TRANSACTION_BYTES)} bytes
          <Sub>FundFlow keeps it at or under {formatInteger(HEDGE_TARGET_BYTES)} bytes so your wallet can run its safety checks</Sub>
        </Row>
        <Row term="Accounts">
          {formatInteger(q.staticAccounts)} static + {formatInteger(q.lookupAccounts)} from lookup tables
        </Row>
        <Row term="Compute units">
          {formatInteger(q.unitsConsumed)} used in simulation
          <Sub>Limit {formatInteger(q.computeUnitLimit)}</Sub>
        </Row>
        <Row term="Network fee">{sol(q.networkFeeLamports)}</Row>
        {route && <Row term="Jupiter route">{route === "direct" ? "Direct" : "Multi-hop"}</Row>}
      </dl>
    </details>
  );
}

function SolscanLink({ signature }: { signature: string }) {
  return (
    <a
      href={solscanTransactionUrl(signature)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 w-fit items-center font-medium text-foreground underline-offset-4 hover:underline"
    >
      View on Solscan
      <span className="sr-only"> (opens in a new tab)</span>
      <span aria-hidden="true">&nbsp;↗</span>
    </a>
  );
}

/** A labelled part of a transaction in the preview. */
export function Leg({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-muted-foreground">{term}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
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
      <dd className="text-right tabular-nums">{children}</dd>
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

/** Under every button that leads to a wallet signature. */
export const TRUST_NOTE = "FundFlow has no smart contract. You sign one transaction with Jupiter and Phoenix directly. FundFlow never holds your funds.";

function Footer({ children, close = "Cancel", note }: { children?: React.ReactNode; close?: string; note?: string }) {
  return (
    <DialogFooter className="-mx-5 -mb-5 p-4 sm:flex-wrap">
      <DialogClose render={<Button variant="outline" className="h-11" />}>{close}</DialogClose>
      {children}
      {note && <p className="basis-full text-xs text-pretty text-muted-foreground max-sm:order-first sm:order-last sm:text-right">{note}</p>}
    </DialogFooter>
  );
}

function ExternalButton({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants(), "h-11")}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}
