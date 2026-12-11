"use client";

import { useEffect, useEffectEvent, useReducer, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { cn } from "cn";

import { logHedgeAttempt } from "@/components/hedge/attempt-log";
import { transactionFromBase64, waitForConfirmation } from "@/components/hedge/send";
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
  buildRequest,
  checkRequest,
  hedgeFlow,
  isExpiredSendError,
  isHolding,
  isWalletRejection,
  parseBuildResponse,
  parseSimulationCheck,
  recordRequest,
  signedTooLate,
  solscanTransactionUrl,
  startFlow,
  stepStatuses,
  unhedgedMessage,
  type FlowEvent,
  type FlowName,
  type FlowParams,
  type FlowState,
  type HedgeStep,
  type StepBuild,
} from "@/lib/hedge-flow";
import { formatTokenAmount, sumTokenUnits } from "@/lib/math";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";

const RECORD_TRIES = 10;
const RECORD_GAP_MS = 3_000;
const TOKEN_DECIMALS_SHOWN = 6;

/** "Two signatures, a few seconds apart": shown in every two-step dialog. */
export const TWO_SIGNATURES_NOTE = "Two signatures, a few seconds apart. Between them, the price can move slightly.";

/**
 * Tells FundFlow about a landed step; /api/hedges reads it from the chain and
 * answers 202 until the RPC (and Phoenix, for a trade) shows it.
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

/** What the person holds without a short: from this dialog's builds, else what the page knows. */
function heldText(state: FlowState, symbol: string, held: string | undefined): string {
  const spot = state.landed.find((l) => l.step === "openSpot")?.build;
  const units =
    "build" in state && state.build?.step === "closeSpot"
      ? { raw: state.build.quote.tokensInUnits, decimals: state.build.quote.decimals, about: false }
      : spot?.step === "openSpot"
        ? { raw: spot.quote.tokensOutUnits, decimals: spot.quote.decimals, about: true }
        : null;
  if (units) return `${units.about ? "about " : ""}${formatTokenAmount(sumTokenUnits([units.raw], units.decimals), TOKEN_DECIMALS_SHOWN)} ${symbol}`;
  return held ?? `your ${symbol}`;
}

/** "Earn [logo] SOL": the dialog's title, the token beside the action. */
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
 * Opening or closing a hedge in two signatures (or withdrawing margin in one):
 * each step is built and checked on the server → previewed → built fresh on
 * Sign → simulated once more → signed in the wallet (signTransaction only) →
 * sent through /api/rpc with preflight → confirmed → recorded. The next step
 * is built only once the previous one is recorded. `start` opens it part-way
 * (from Portfolio: the short or the sale still to do).
 */
export function TwoStepDialog({
  flow,
  start,
  params,
  displaySymbol,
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
  held,
  done,
  onRecorded,
  onKept,
  className,
}: {
  flow: FlowName;
  start?: { step: HedgeStep; auto?: boolean };
  /** The market, size and leverage every build asks for. */
  params: FlowParams;
  /** The coin as people know it ("BONK" for Phoenix's kBONK market); the market symbol when they're the same. */
  displaySymbol?: string;
  title: React.ReactNode;
  description: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shown above the steps: choices that change `params` re-quote the first step. */
  header?: (state: FlowState) => React.ReactNode;
  preview: (build: StepBuild) => React.ReactNode;
  /** The preview's main button for this step: "Earn", "Close"… */
  signLabel: (step: HedgeStep) => string;
  /** False while a confirmation the preview asks for isn't ticked yet: the main button stays off. */
  canSign?: boolean;
  /** Why the first step can't be quoted right now: shown instead of it. */
  unavailable?: string | null;
  /** Extra ways out of a refusal, by the server's kind ("leverage", "leverageChanged"…). */
  blockedActions?: (kind: string) => React.ReactNode;
  /** What the person holds, as the page knows it ("0.52 SOL"), for a dialog opened part-way. */
  held?: string;
  done: (state: FlowState) => React.ReactNode;
  /** Each recorded step: the page reloads what it shows. */
  onRecorded?: () => void;
  onKept?: () => void;
  className?: string;
}) {
  const [state, dispatch] = useReducer(hedgeFlow, null, () => startFlow(flow, start?.step, start?.auto));
  const busy = state.phase === "signing" || state.phase === "confirming" || (state.phase === "recording" && !state.stalled);
  // New choices (another size or leverage) drop the first step's quote on screen for a fresh one.
  const paramsKey = JSON.stringify(params);
  const [quotedFor, setQuotedFor] = useState(paramsKey);
  if (quotedFor !== paramsKey) {
    setQuotedFor(paramsKey);
    if (state.landed.length === 0 && !isHolding(state)) dispatch({ type: "requote" });
  }
  // "Keep it": nothing is stored; the dialog closes and Portfolio keeps the token as unhedged with a Sell button.
  const keep = () => {
    dispatch({ type: "recover", action: "keep" });
    onKept?.();
    onOpenChange(false);
  };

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
            symbol={displaySymbol ?? params.symbol}
            preview={preview}
            signLabel={signLabel}
            canSign={canSign}
            unavailable={unavailable ?? null}
            blockedActions={blockedActions}
            held={held}
            done={done}
            onRecorded={onRecorded}
            onKeep={keep}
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
  symbol,
  preview,
  signLabel,
  canSign,
  unavailable,
  blockedActions,
  held,
  done,
  onRecorded,
  onKeep,
}: {
  state: FlowState;
  dispatch: (event: FlowEvent) => void;
  params: FlowParams;
  symbol: string;
  preview: (build: StepBuild) => React.ReactNode;
  signLabel: (step: HedgeStep) => string;
  canSign: boolean;
  unavailable: string | null;
  blockedActions?: (kind: string) => React.ReactNode;
  held?: string;
  done: (state: FlowState) => React.ReactNode;
  onRecorded?: () => void;
  onKeep: () => void;
}) {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  // The first step waits while its choices can't be quoted (no size, past the market's limit).
  const paused = unavailable !== null && state.landed.length === 0 && !isHolding(state);
  const build = wallet && !paused ? buildRequest(state, wallet, params) : null;
  const buildKey = build ? JSON.stringify(build) : null;
  const recording = recordRequest(state);
  const recordKey = recording ? JSON.stringify(recording) : null;
  // The last check's own refusal kind ("leverageChanged"), which the flow files under "simulation".
  const [checkKind, setCheckKind] = useState<string | null>(null);

  // Build the step's transaction on the server; it checks and simulates it before answering.
  useEffect(() => {
    if (!buildKey) return;
    const { endpoint, body } = JSON.parse(buildKey) as { endpoint: string; body: Record<string, unknown> };
    const controller = new AbortController();
    fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal })
      .then(async (res) => {
        if (res.status === 429) return dispatch({ type: "quoteFailed", message: "Too many quotes in a minute. Wait a moment and try again." });
        const result = parseBuildResponse(state.step, await res.json().catch(() => null));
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
        if (!verdict) return dispatch({ type: "checkFailed", expired: false, reason: "other", message: "Couldn't check the transaction one last time." });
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
  useEffect(() => {
    if (state.phase !== "signing") return;
    let stale = false;
    const { build } = state;
    const log = (event: Parameters<typeof logHedgeAttempt>[0]["event"], extra?: { signature?: string; error?: unknown }) =>
      logHedgeAttempt({ flow: state.flow, step: build.step, event, build, ...extra });
    (async () => {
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
      // A signature that sat in the wallet too long carries a stale quote and blockhash: build again instead.
      if (signedTooLate({ openedAt, now: Date.now(), expiresAt: build.expiresAt })) {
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
        dispatch({ type: "sendFailed", message: "Solana refused the transaction, so nothing was sent." });
      }
    })();
    return () => {
      stale = true;
    };
  }, [state, signTransaction, connection, dispatch]);

  // Wait for it to land.
  useEffect(() => {
    if (state.phase !== "confirming") return;
    const controller = new AbortController();
    const { signature, build } = state;
    waitForConfirmation(connection, signature, Number(build.lastValidBlockHeight), controller.signal)
      .then((outcome) => {
        logHedgeAttempt({ flow: state.flow, step: build.step, event: outcome === "expired" ? "sendExpired" : outcome, build, signature });
        dispatch({ type: outcome === "expired" ? "sendExpired" : outcome });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [state, connection, dispatch]);

  // Record it; only then is the next step built. The page reloads what it shows, whichever callback it passes now.
  const recorded = useEffectEvent(() => onRecorded?.());
  useEffect(() => {
    if (!recordKey) return;
    const controller = new AbortController();
    record(JSON.parse(recordKey) as Record<string, unknown>, controller.signal).then((saved) => {
      if (controller.signal.aborted) return;
      if (!saved) return dispatch({ type: "recordStalled" });
      dispatch({ type: "recorded" });
      recorded();
    });
    return () => controller.abort();
  }, [recordKey, dispatch]);

  const steps = stepStatuses(state, symbol);
  const current = steps.find((s) => s.step === state.step);
  const holding = isHolding(state);

  return (
    <>
      {state.flow !== "withdraw" && (
        <div className="flex flex-col gap-2 border-t pt-3">
          <ol aria-label="Signatures" className="flex flex-col gap-2">
            {steps.map((s) => (
              <li key={s.step} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className={cn("font-medium", s.status === "Next" && "text-muted-foreground")}>
                  Step {s.position} of {s.of}: {s.title}
                </span>
                <span className="flex items-center gap-3 text-sm text-muted-foreground">
                  <span>{s.status}</span>
                  {s.signature && <SolscanLink signature={s.signature} label={s.title} />}
                </span>
              </li>
            ))}
          </ol>
          <p className="text-[13px] text-muted-foreground">{TWO_SIGNATURES_NOTE}</p>
        </div>
      )}
      <Body
        state={state}
        dispatch={dispatch}
        symbol={symbol}
        paused={paused}
        unavailable={unavailable}
        preview={preview}
        signLabel={signLabel}
        canSign={canSign}
        blockedActions={(kind) => blockedActions?.(kind === "simulation" ? (checkKind ?? kind) : kind)}
        held={heldText(state, symbol, held)}
        done={done}
        holding={holding}
        currentTitle={current?.title ?? ""}
        onKeep={onKeep}
      />
    </>
  );
}

function Body({
  state,
  dispatch,
  symbol,
  paused,
  unavailable,
  preview,
  signLabel,
  canSign,
  blockedActions,
  held,
  done,
  holding,
  currentTitle,
  onKeep,
}: {
  state: FlowState;
  dispatch: (event: FlowEvent) => void;
  symbol: string;
  paused: boolean;
  unavailable: string | null;
  preview: (build: StepBuild) => React.ReactNode;
  signLabel: (step: HedgeStep) => string;
  canSign: boolean;
  blockedActions: (kind: string) => React.ReactNode;
  held: string;
  done: (state: FlowState) => React.ReactNode;
  holding: boolean;
  currentTitle: string;
  onKeep: () => void;
}) {
  if (paused && (state.phase === "quoting" || state.phase === "preview" || state.phase === "blocked")) {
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
          {state.notice && <Status notice={state.notice} />}
          <Footer>
            <Button className="h-11" disabled={!canSign} onClick={() => dispatch({ type: "sign" })}>
              {signLabel(state.step)}
            </Button>
          </Footer>
        </>
      );
    case "refreshing":
      return (
        <>
          <Status notice={state.notice}>
            {holding ? `${currentTitle}: getting a fresh quote, then your wallet opens…` : "Getting a fresh quote before your wallet opens…"}
          </Status>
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
      return <Status>{currentTitle}: approve it in your wallet…</Status>;
    case "confirming":
      return <Status>Sent. Waiting for Solana to confirm…</Status>;
    case "recording":
      return state.stalled ? (
        <>
          <p role="alert" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
            It landed on Solana, but FundFlow can&apos;t see it yet, so the next step waits. Try again in a moment.
          </p>
          <Footer close="Close">
            <Button className="h-11" onClick={() => dispatch({ type: "retryRecord" })}>
              Try again
            </Button>
          </Footer>
        </>
      ) : (
        <Status>Confirmed. Saving it to your Portfolio…</Status>
      );
    case "blocked":
      return (
        <>
          <p role="alert" className="rounded-lg bg-muted px-3 py-2.5 text-pretty">
            {state.message}
          </p>
          <Footer>
            {blockedActions(state.kind)}
            {state.kind === "notActivated" ? (
              <ExternalButton href={PHOENIX_ACTIVATE_URL}>Activate on Phoenix</ExternalButton>
            ) : state.kind === "unhedged" ? (
              <Link href="/portfolio" className={cn(buttonVariants(), "h-11")}>
                Open Portfolio
              </Link>
            ) : state.kind === "unavailable" ? null : (
              <Button className="h-11" onClick={() => dispatch({ type: "requote" })}>
                Try again
              </Button>
            )}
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
            <Button className="h-11" onClick={() => dispatch({ type: "requote" })}>
              Try again
            </Button>
          </Footer>
        </>
      );
    case "recovery":
      return (
        <>
          <div role="alert" className="flex flex-col gap-1 rounded-lg bg-warning-bg px-3 py-2.5 text-pretty">
            <p className="font-semibold">{unhedgedMessage(state.flow === "open" ? "spotOnly" : "closing", held)}</p>
            <p className="text-sm">{state.message}</p>
          </div>
          <DialogFooter className="-mx-5 -mb-5 p-4">
            {state.flow === "open" ? (
              <>
                <Button variant="outline" className="h-11" onClick={() => dispatch({ type: "recover", action: "sellBack" })}>
                  Sell back to USDC
                </Button>
                <Button className="h-11" onClick={() => dispatch({ type: "recover", action: "retryShort" })}>
                  Retry short
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" className="h-11" onClick={onKeep}>
                  Keep it
                </Button>
                <Button className="h-11" onClick={() => dispatch({ type: "recover", action: "retrySell" })}>
                  Retry sell
                </Button>
              </>
            )}
          </DialogFooter>
        </>
      );
    case "done":
      return (
        <>
          <p role="status" className="font-medium text-positive">
            {done(state)}
          </p>
          <Footer close="Close" />
        </>
      );
    case "kept":
      return <Status>{`Kept: ${symbol} stays in your wallet.`}</Status>;
  }
}

function SolscanLink({ signature, label }: { signature: string; label: string }) {
  return (
    <a
      href={solscanTransactionUrl(signature)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 items-center font-medium text-foreground underline-offset-4 hover:underline sm:min-h-0"
    >
      Solscan
      <span className="sr-only">: {label} (opens in a new tab)</span>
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

function Footer({ children, close = "Cancel" }: { children?: React.ReactNode; close?: string }) {
  return (
    <DialogFooter className="-mx-5 -mb-5 p-4">
      <DialogClose render={<Button variant="outline" className="h-11" />}>{close}</DialogClose>
      {children}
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
