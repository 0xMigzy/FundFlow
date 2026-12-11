// Opening or closing a hedge as the browser sees it: two simple transactions,
// one signature each, a few seconds apart. Each step goes quote → preview →
// fresh build on Sign → last check → sign → send → confirm → record, and the
// second step is built only once the first is recorded. A second step that
// fails or is declined leaves a recovery: open → Retry short / Sell back to
// USDC; close → Retry sell / Keep it. Pure, so every step and way out is testable.
import type { HedgeFailure, HedgeFailureKind, OpenShortQuote, OpenSpotQuote } from "@/lib/hedge";
import type { CloseShortQuote, CloseSpotQuote, WithdrawQuote } from "@/lib/hedge-close";
import type { Leg } from "@/lib/hedge-tx";
import { valueUsd } from "@/lib/math";

export const CANCELLED_MESSAGE = "Cancelled. Nothing was sent.";
export const REVERTED_MESSAGE = "Nothing changed: Solana reverted the transaction.";
export const EXPIRED_NOTICE = "The quote expired, so here's a fresh one.";
export const WALLET_NOT_OPENED = "Your wallet wasn't opened.";
export const SIGNED_TOO_LATE_NOTICE = "You were in your wallet for a while, so here's a fresh quote. Nothing was sent; sign again.";
/** A signature that took longer than this in the wallet isn't sent: its quote and blockhash are stale. */
export const WALLET_MAX_MS = 30_000;
/** Server QUOTE_TTL_MS: a quote's lifetime, used when a build doesn't say when it was quoted. */
export const QUOTE_TTL_MS = 30_000;
/** The build routes' limit on excluded Jupiter DEX labels. */
export const MAX_EXCLUDED_DEXES = 8;
const USDC_DECIMALS = 6;

/** One signature: a single-protocol transaction. */
export type HedgeStep = "openSpot" | "openShort" | "closeShort" | "closeSpot" | "withdraw";
/** What the dialog does: open a hedge (buy, then short), close one (close the short, then sell), or withdraw idle margin. */
export type FlowName = "open" | "close" | "withdraw";

export const FLOW_STEPS: Record<FlowName, readonly HedgeStep[]> = {
  open: ["openSpot", "openShort"],
  close: ["closeShort", "closeSpot"],
  withdraw: ["withdraw"],
};

export const STEP_ENDPOINT: Record<HedgeStep, string> = {
  openSpot: "/api/hedge/open/spot",
  openShort: "/api/hedge/open/short",
  closeShort: "/api/hedge/close/short",
  closeSpot: "/api/hedge/close/spot",
  withdraw: "/api/hedge/withdraw",
};

/** Steps with a Jupiter swap, which can route around a DEX whose pool failed. */
const SWAP_STEPS: readonly HedgeStep[] = ["openSpot", "closeSpot"];

/** Why a simulation failed, as /api/hedge/simulate and a build's simulation refusal say. */
export type SimulationReason = "priceMoved" | "routeFailed" | "positionChanged" | "funds" | "expired" | "other";
const SIMULATION_REASONS: readonly SimulationReason[] = ["priceMoved", "routeFailed", "positionChanged", "funds", "expired", "other"];

// ---------------------------------------------------------------------------
// What each build route quotes (src/lib/hedge.ts and hedge-close.ts)

export type StepQuote = {
  openSpot: OpenSpotQuote;
  openShort: OpenShortQuote;
  closeShort: CloseShortQuote;
  closeSpot: CloseSpotQuote;
  withdraw: WithdrawQuote;
};

/** A built, checked, unsigned transaction and what its preview shows. */
export type Built<Q = unknown> = { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quotedAt: number; quote: Q };
/** A build tagged with its step, so the quote's shape follows from `step`. */
export type StepBuild = { [S in HedgeStep]: Built<StepQuote[S]> & { step: S } }[HedgeStep];

/** The field each step's quote must carry to be its own. */
const QUOTE_KEY: Record<HedgeStep, string> = {
  openSpot: "tokensOutUnits",
  openShort: "baseUnits",
  closeShort: "baseUnits",
  closeSpot: "tokensInUnits",
  withdraw: "withdrawUnits",
};

// ---------------------------------------------------------------------------
// State

export type Phase =
  /** Building the step's transaction for the preview. */
  | { phase: "quoting"; notice?: string }
  | { phase: "preview"; build: StepBuild; notice?: string }
  /** A fresh build that goes straight to the last check: Sign, the second step, a retry, a rebuild after expiry. */
  | { phase: "refreshing"; build?: StepBuild; notice?: string }
  | { phase: "checking"; build: StepBuild }
  | { phase: "signing"; build: StepBuild }
  | { phase: "confirming"; build: StepBuild; signature: string }
  /** Landed: telling FundFlow, which reads it from the chain. `stalled` once FundFlow can't see it after its tries. */
  | { phase: "recording"; build: StepBuild; signature: string; stalled: boolean }
  /** The first step can't be built or checked: nothing was sent. */
  | { phase: "blocked"; kind: HedgeFailureKind | "error"; message: string; reason?: SimulationReason }
  /** The first step was sent and didn't go through. */
  | { phase: "failed"; message: string; signature?: string }
  /** A later step failed or was declined after an earlier one landed: the person holds the token without a short. */
  | { phase: "recovery"; message: string; signature?: string }
  | { phase: "done" }
  /** "Keep it": the token stays in the wallet, nothing is stored. */
  | { phase: "kept" };

export type Landed = { step: HedgeStep; signature: string; build: StepBuild };

export type FlowState = Phase & {
  flow: FlowName;
  step: HedgeStep;
  /** Steps that landed and were recorded in this dialog, in order. */
  landed: Landed[];
  /** Jupiter DEXes whose pool failed a check here; every later swap build routes around them. */
  excludeDexes: string[];
};

export type RecoveryAction = "retryShort" | "sellBack" | "retrySell" | "keep";

export type FlowEvent =
  | { type: "quoted"; result: StepBuild | HedgeFailure }
  | { type: "quoteFailed"; message: string }
  | { type: "expired" }
  | { type: "requote" }
  | { type: "sign" }
  | { type: "checked" }
  | { type: "checkFailed"; expired: boolean; message: string; reason: SimulationReason; excludeDex?: string }
  | { type: "signedTooLate" }
  | { type: "rejected" }
  | { type: "sendExpired" }
  | { type: "sent"; signature: string }
  | { type: "sendFailed"; message: string }
  | { type: "landed" }
  | { type: "reverted" }
  | { type: "recorded" }
  | { type: "recordStalled" }
  | { type: "retryRecord" }
  | { type: "recover"; action: RecoveryAction };

/**
 * A fresh flow at `step` (its first by default). The first step and a step
 * started from Portfolio are previewed before signing; `auto` builds straight
 * to the last check (a recovery the person just asked for).
 */
export function startFlow(flow: FlowName, step: HedgeStep = FLOW_STEPS[flow][0], auto = false): FlowState {
  return { flow, step, landed: [], excludeDexes: [], ...(auto ? { phase: "refreshing" } : { phase: "quoting" }) };
}

/** After the flow's first step: the person holds the token unhedged until this step lands. */
export function isHolding(state: Pick<FlowState, "flow" | "step">): boolean {
  return state.flow !== "withdraw" && state.step !== FLOW_STEPS[state.flow][0];
}

const keep = (s: FlowState) => ({ flow: s.flow, step: s.step, landed: s.landed, excludeDexes: s.excludeDexes });
const to = (s: FlowState, phase: Phase): FlowState => ({ ...keep(s), ...phase });

/** Build again: the first step shows its new preview; a later step goes straight to the check and the wallet. */
const rebuild = (s: FlowState, notice: string): FlowState => to(s, isHolding(s) ? { phase: "refreshing", notice } : { phase: "quoting", notice });

/** A DEX to route around, once, up to the routes' limit. */
export function withExcludedDex(list: readonly string[], dex: string | undefined): string[] {
  if (!dex || list.includes(dex) || list.length >= MAX_EXCLUDED_DEXES) return [...list];
  return [...list, dex];
}

/** Something stopped this step: blocked or failed on the first step, a recovery on a later one. */
function stop(
  s: FlowState,
  f: { kind: HedgeFailureKind | "error"; message: string; reason?: SimulationReason; excludeDex?: string; signature?: string },
  sent: boolean
): FlowState {
  const excludeDexes = f.reason === "routeFailed" && SWAP_STEPS.includes(s.step) ? withExcludedDex(s.excludeDexes, f.excludeDex) : s.excludeDexes;
  const next = { ...s, excludeDexes };
  if (isHolding(s)) return to(next, { phase: "recovery", message: f.message, ...(f.signature ? { signature: f.signature } : {}) });
  if (sent) return to(next, { phase: "failed", message: f.message, ...(f.signature ? { signature: f.signature } : {}) });
  return to(next, { phase: "blocked", kind: f.kind, message: f.message, ...(f.reason ? { reason: f.reason } : {}) });
}

export function hedgeFlow(state: FlowState, event: FlowEvent): FlowState {
  const s = state;
  switch (event.type) {
    case "quoted": {
      if (s.phase !== "quoting" && s.phase !== "refreshing") return s;
      const { result } = event;
      if (result.ok) {
        if (result.step !== s.step) return s;
        // A fresh build after Sign (or for a later step) goes straight to the last check; it isn't previewed again.
        return to(s, s.phase === "refreshing" ? { phase: "checking", build: result } : { phase: "preview", build: result });
      }
      if (result.kind === "expired") return to(s, { phase: s.phase, notice: EXPIRED_NOTICE });
      return stop(s, { ...result, ...simulationDetail(result) }, false);
    }
    case "quoteFailed":
      return s.phase === "quoting" || s.phase === "refreshing" ? stop(s, { kind: "error", message: event.message }, false) : s;
    case "expired":
      return s.phase === "preview" ? to(s, { phase: "quoting", notice: EXPIRED_NOTICE }) : s;
    case "requote":
      return s.phase === "blocked" || s.phase === "failed" || s.phase === "preview" ? to(s, { phase: "quoting" }) : s;
    case "sign":
      return s.phase === "preview" ? to(s, { phase: "refreshing", build: s.build }) : s;
    case "checked":
      return s.phase === "checking" ? to(s, { phase: "signing", build: s.build }) : s;
    case "checkFailed":
      if (s.phase !== "checking") return s;
      if (event.expired) return rebuild(s, EXPIRED_NOTICE);
      return stop(s, { kind: "simulation", message: `${event.message} ${WALLET_NOT_OPENED}`, reason: event.reason, excludeDex: event.excludeDex }, false);
    case "signedTooLate":
      return s.phase === "signing" ? rebuild(s, SIGNED_TOO_LATE_NOTICE) : s;
    case "rejected":
      if (s.phase !== "signing") return s;
      return isHolding(s) ? stop(s, { kind: "error", message: CANCELLED_MESSAGE }, true) : to(s, { phase: "preview", build: s.build, notice: CANCELLED_MESSAGE });
    case "sendExpired":
      return s.phase === "signing" || s.phase === "confirming" ? rebuild(s, EXPIRED_NOTICE) : s;
    case "sent":
      return s.phase === "signing" ? to(s, { phase: "confirming", build: s.build, signature: event.signature }) : s;
    case "sendFailed":
      return s.phase === "signing" ? stop(s, { kind: "error", message: event.message }, true) : s;
    case "landed":
      return s.phase === "confirming" ? to(s, { phase: "recording", build: s.build, signature: s.signature, stalled: false }) : s;
    case "reverted":
      return s.phase === "confirming" ? stop(s, { kind: "error", message: REVERTED_MESSAGE, signature: s.signature }, true) : s;
    case "recordStalled":
      return s.phase === "recording" ? to(s, { ...s, stalled: true }) : s;
    case "retryRecord":
      return s.phase === "recording" && s.stalled ? to(s, { ...s, stalled: false }) : s;
    case "recorded": {
      if (s.phase !== "recording") return s;
      const landed = [...s.landed, { step: s.step, signature: s.signature, build: s.build }];
      const steps = FLOW_STEPS[s.flow];
      const at = steps.indexOf(s.step);
      // Only now is the next step built: from the recorded first step, with a fresh quote, Phoenix state and blockhash.
      const next = at >= 0 && at < steps.length - 1 ? steps[at + 1] : null;
      return next
        ? { flow: s.flow, step: next, landed, excludeDexes: s.excludeDexes, phase: "refreshing" }
        : { flow: s.flow, step: s.step, landed, excludeDexes: s.excludeDexes, phase: "done" };
    }
    case "recover": {
      if (s.phase !== "recovery") return s;
      const go = (step: HedgeStep): FlowState => ({ ...keep(s), step, phase: "refreshing" });
      switch (event.action) {
        case "retryShort":
          return s.flow === "open" ? go("openShort") : s;
        case "sellBack":
          return s.flow === "open" ? go("closeSpot") : s;
        case "retrySell":
          return s.flow === "close" ? go("closeSpot") : s;
        case "keep":
          return s.flow === "close" ? to(s, { phase: "kept" }) : s;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Requests

export type FlowParams = { symbol: string; amountUsd: number; leverage: number };

/** The build to fetch for the current step, or null when this phase builds nothing. */
export function buildRequest(state: FlowState, wallet: string, params: FlowParams): { endpoint: string; body: Record<string, unknown> } | null {
  if (state.phase !== "quoting" && state.phase !== "refreshing") return null;
  const { symbol, amountUsd, leverage } = params;
  const exclude = SWAP_STEPS.includes(state.step) && state.excludeDexes.length > 0 ? { excludeDexes: state.excludeDexes } : {};
  const body: Record<HedgeStep, Record<string, unknown>> = {
    openSpot: { wallet, symbol, amountUsd, leverage, ...exclude },
    openShort: { wallet, symbol, leverage },
    closeShort: { wallet, symbol },
    closeSpot: { wallet, symbol, ...exclude },
    withdraw: { wallet },
  };
  return { endpoint: STEP_ENDPOINT[state.step], body: body[state.step] };
}

/** /api/hedge/simulate's body for the build in the last check: `hedge` re-reads Phoenix's leverage limit and funding for the steps that open a short. */
export function checkRequest(state: FlowState): Record<string, unknown> | null {
  if (state.phase !== "checking") return null;
  const { build } = state;
  const base = { transaction: build.transaction, legs: build.legs, flow: state.flow, step: build.step, quotedAt: build.quotedAt };
  if (build.step === "openSpot") {
    const q = build.quote;
    return { ...base, hedge: { symbol: q.symbol, amountUsd: Number(q.usdcInUnits) / 10 ** USDC_DECIMALS, leverage: q.leverage } };
  }
  if (build.step === "openShort") {
    const q = build.quote;
    return { ...base, hedge: { symbol: q.symbol, amountUsd: valueUsd(Number(q.baseUnits), q.markPriceUsd), leverage: q.leverage } };
  }
  return base;
}

/** POST /api/hedges' body for the landed step, or null when there's nothing to record (or it stalled). */
export function recordRequest(state: FlowState): Record<string, unknown> | null {
  if (state.phase !== "recording" || state.stalled) return null;
  const { build } = state;
  return {
    signature: state.signature,
    step: build.step,
    // Withdrawals aren't tied to a market.
    symbol: build.step === "withdraw" ? "USDC" : build.quote.symbol.toUpperCase(),
    ...(build.step === "openShort" ? { leverage: build.quote.leverage } : {}),
  };
}

/** The signature took too long in the wallet, or outlived its quote: don't send it. */
export function signedTooLate(input: { openedAt: number; now: number; expiresAt: number }): boolean {
  return input.now - input.openedAt > WALLET_MAX_MS || input.now > input.expiresAt + QUOTE_TTL_MS;
}

// ---------------------------------------------------------------------------
// Words

/** "Buy SOL on Jupiter", "Short SOL on Phoenix"… */
export function stepTitle(step: HedgeStep, symbol: string): string {
  switch (step) {
    case "openSpot":
      return `Buy ${symbol} on Jupiter`;
    case "openShort":
      return `Short ${symbol} on Phoenix`;
    case "closeShort":
      return `Close the ${symbol} short on Phoenix`;
    case "closeSpot":
      return `Sell ${symbol} on Jupiter`;
    case "withdraw":
      return "Withdraw USDC from Phoenix";
  }
}

/** What an unhedged holding means and what can be done about it: a short failed after the buy, or the sale after the short closed. */
export function unhedgedMessage(state: "spotOnly" | "closing", held: string): string {
  return state === "spotOnly" ? `You hold ${held} without a short. Price moves now affect you.` : `Your short is closed. You still hold ${held}.`;
}

export type StepStatus = { step: HedgeStep; position: number; of: number; title: string; status: string; signature: string | null };

const PHASE_STATUS: Record<Phase["phase"], string> = {
  quoting: "Getting a live quote…",
  preview: "Ready to sign",
  refreshing: "Getting a fresh quote…",
  checking: "Checking before your wallet opens…",
  signing: "Waiting for your signature…",
  confirming: "Sent. Waiting for Solana to confirm…",
  recording: "Confirmed. Saving it to your Portfolio…",
  blocked: "Not sent",
  failed: "Didn't go through",
  recovery: "Not done",
  done: "Done",
  kept: "Not done",
};

/** Each step of the flow with a plain status and, once landed, its signature: "Step 1 of 2: Buy SOL on Jupiter · Done". */
export function stepStatuses(state: FlowState, symbol: string): StepStatus[] {
  const steps = FLOW_STEPS[state.flow];
  // A sale back to USDC takes the place of the short as the open's step 2.
  const shown = steps.map((step, i) => (i === steps.length - 1 && !steps.includes(state.step) ? state.step : step));
  return shown.map((step, i) => {
    const landed = state.landed.find((l) => l.step === step);
    const base = { step, position: i + 1, of: shown.length, title: stepTitle(step, symbol) };
    if (landed) return { ...base, status: "Done", signature: landed.signature };
    if (step === state.step) {
      const signature = "signature" in state && state.signature ? state.signature : null;
      const status = state.phase === "recording" && state.stalled ? "Confirmed. FundFlow can't see it yet." : PHASE_STATUS[state.phase];
      return { ...base, status, signature };
    }
    return { ...base, status: i < shown.indexOf(state.step) ? "Done earlier" : "Next", signature: null };
  });
}

// ---------------------------------------------------------------------------
// Parsing

const isReason = (value: unknown): value is SimulationReason => SIMULATION_REASONS.includes(value as SimulationReason);

/** A simulation refusal's reason and failing DEX, when the server gave them. */
function simulationDetail(body: Record<string, unknown>): { reason?: SimulationReason; excludeDex?: string } {
  return {
    ...(isReason(body.reason) ? { reason: body.reason } : {}),
    ...(typeof body.excludeDex === "string" && body.excludeDex ? { excludeDex: body.excludeDex } : {}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** A build route's answer for `step`, or null for anything that isn't one (an error page, a bare { error }, another step's quote). */
export function parseBuildResponse(step: HedgeStep, body: unknown): StepBuild | HedgeFailure | null {
  if (!isRecord(body)) return null;
  if (body.ok === true) {
    const { transaction, legs, lastValidBlockHeight, expiresAt, quotedAt, quote } = body;
    if (typeof transaction !== "string" || typeof lastValidBlockHeight !== "string" || typeof expiresAt !== "number") return null;
    if (!Array.isArray(legs) || !isRecord(quote) || typeof quote[QUOTE_KEY[step]] !== "string") return null;
    if (quotedAt !== undefined && typeof quotedAt !== "number") return null;
    // Our own route built the quote; its fields are typed there. A build without quotedAt was quoted one TTL before it expires.
    return { ...body, step, quotedAt: quotedAt ?? expiresAt - QUOTE_TTL_MS } as StepBuild;
  }
  if (body.ok === false && typeof body.kind === "string" && typeof body.message === "string") {
    return body as HedgeFailure;
  }
  return null;
}

/** Wallet errors and their causes, flattened to messages and codes. */
function errorChain(error: unknown): { message: string; code: unknown }[] {
  const out: { message: string; code: unknown }[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    out.push({
      message: "message" in current && typeof current.message === "string" ? current.message : "",
      code: "code" in current ? current.code : undefined,
    });
    current = "error" in current ? current.error : "cause" in current ? current.cause : null;
  }
  return out;
}

/** The person closed or declined the wallet's prompt (EIP-1193 code 4001, or the wallet's own words). */
export function isWalletRejection(error: unknown): boolean {
  return errorChain(error).some(({ message, code }) => code === 4001 || /reject|declin|denied|cancel/i.test(message));
}

/** The RPC refused the transaction because its blockhash is gone: the quote expired before it was sent. */
export function isExpiredSendError(error: unknown): boolean {
  return errorChain(error).some(({ message }) => /blockhash not found|block height exceeded|BlockhashNotFound/i.test(message));
}

export type SignatureStatus = { confirmationStatus?: string | null; err: unknown } | null;

/** One poll of a sent transaction: landed, reverted on-chain, still pending, or never landed before its blockhash expired. */
export function confirmationOutcome(input: {
  status: SignatureStatus;
  blockHeight: number;
  lastValidBlockHeight: number;
}): "landed" | "reverted" | "pending" | "expired" {
  const { status } = input;
  if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
    return status.err === null ? "landed" : "reverted";
  }
  if (!status && input.blockHeight > input.lastValidBlockHeight) return "expired";
  return "pending";
}

export const solscanTransactionUrl = (signature: string) => `https://solscan.io/tx/${signature}`;

/** /api/hedge/simulate's verdict, or null for anything else. */
export function parseSimulationCheck(
  body: unknown
): { ok: true } | { ok: false; expired: boolean; message: string; reason: SimulationReason; excludeDex?: string } | null {
  if (!isRecord(body)) return null;
  if (body.ok === true) return { ok: true };
  if (body.ok === false && typeof body.message === "string") {
    const { reason, excludeDex } = simulationDetail(body);
    return { ok: false, expired: body.expired === true, message: body.message, reason: reason ?? "other", ...(excludeDex ? { excludeDex } : {}) };
  }
  return null;
}
