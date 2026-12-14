// Opening or closing a hedge (or withdrawing idle margin) as the browser sees
// it: ONE transaction and ONE signature. quote → preview → fresh build on Sign
// → last check (simulation) → sign → send → confirm → record. Opening and
// closing put both legs in that one transaction, so if any part fails neither
// leg executes. A send whose outcome isn't known is confirmed on-chain before
// anything can be retried, and a signature is never sent twice. Pure, so every
// phase and way out is testable.
import type { HedgeFailure, HedgeFailureKind, OpenQuote } from "@/lib/hedge";
import type { CloseQuote, WithdrawQuote } from "@/lib/hedge-close";
import type { Leg } from "@/lib/hedge-tx";

export const CANCELLED_MESSAGE = "Cancelled. Nothing was sent.";
export const EXPIRED_NOTICE = "The quote expired, so here's a fresh one.";
export const WALLET_NOT_OPENED = "Your wallet wasn't opened.";
export const SIGNED_TOO_LATE_NOTICE = "You were in your wallet for a while, so here's a fresh quote. Nothing was sent; sign again.";
/** What an opening or closing transaction promises, shown wherever one is signed. */
export const ATOMIC_NOTE = "Both legs in one transaction. If any part fails, neither leg executes.";
/** What a failed transaction can still cost. */
export const NETWORK_FEE_NOTE = "A transaction that fails on-chain can still cost its small network fee in SOL.";
/** A signature that took longer than this in the wallet isn't sent: its quote and blockhash are stale. */
export const WALLET_MAX_MS = 30_000;
/** Server QUOTE_TTL_MS: a quote's lifetime, used when a build doesn't say when it was quoted. */
export const QUOTE_TTL_MS = 30_000;
/** The build routes' limit on excluded Jupiter DEX labels. */
export const MAX_EXCLUDED_DEXES = 8;

/** What the dialog does: open a hedge, close one, or withdraw idle margin. One transaction each. */
export type FlowName = "open" | "close" | "withdraw";

export const FLOW_ENDPOINT: Record<FlowName, string> = {
  open: "/api/hedge",
  close: "/api/hedge/close",
  withdraw: "/api/hedge/withdraw",
};

/** Why a simulation failed, as /api/hedge/simulate and a build's simulation refusal say. */
export type SimulationReason = "priceMoved" | "routeFailed" | "positionChanged" | "funds" | "expired" | "other";
const SIMULATION_REASONS: readonly SimulationReason[] = ["priceMoved", "routeFailed", "positionChanged", "funds", "expired", "other"];

// ---------------------------------------------------------------------------
// What each build route quotes (src/lib/hedge.ts and hedge-close.ts)

export type FlowQuote = { open: OpenQuote; close: CloseQuote; withdraw: WithdrawQuote };

/** A built, checked, unsigned transaction and what its preview shows. */
export type Built<Q = unknown> = { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quotedAt: number; quote: Q };
/** A build tagged with its flow, so the quote's shape follows from `flow`. */
export type FlowBuild = { [F in FlowName]: Built<FlowQuote[F]> & { flow: F } }[FlowName];

/** The field each flow's quote must carry to be its own. */
const QUOTE_KEY: Record<FlowName, string> = { open: "tokensOutUnits", close: "usdcOutUnits", withdraw: "withdrawUnits" };

// ---------------------------------------------------------------------------
// State

export type Phase =
  /** Building the transaction for the preview. */
  | { phase: "quoting"; notice?: string }
  | { phase: "preview"; build: FlowBuild; notice?: string }
  /** A fresh build that goes straight to the last check: on Sign, after a slow signature, after expiry. */
  | { phase: "refreshing"; build?: FlowBuild; notice?: string }
  | { phase: "checking"; build: FlowBuild }
  | { phase: "signing"; build: FlowBuild }
  /** Sent (or possibly sent): its status is read on-chain until it lands, reverts or its blockhash expires. */
  | { phase: "confirming"; build: FlowBuild; signature: string }
  /** Landed: telling FundFlow, which reads it from the chain. `stalled` once FundFlow can't see it after its tries. */
  | { phase: "recording"; build: FlowBuild; signature: string; stalled: boolean }
  /** It can't be built or checked: nothing was sent. */
  | { phase: "blocked"; kind: HedgeFailureKind | "error"; message: string; reason?: SimulationReason }
  /** It was sent and didn't go through (reverted on-chain, or never landed). */
  | { phase: "failed"; message: string; signature?: string }
  | { phase: "done"; signature: string };

export type FlowState = Phase & {
  flow: FlowName;
  /** Jupiter DEXes whose pool failed a check here; every later build routes around them. */
  excludeDexes: string[];
  /** Signatures sent from this dialog: none is ever sent or recorded twice. */
  submitted: string[];
};

export type FlowEvent =
  | { type: "quoted"; result: FlowBuild | HedgeFailure }
  | { type: "quoteFailed"; message: string }
  | { type: "expired" }
  | { type: "requote" }
  | { type: "sign" }
  | { type: "checked" }
  | { type: "checkFailed"; expired: boolean; message: string; reason: SimulationReason; excludeDex?: string }
  | { type: "signedTooLate" }
  | { type: "rejected" }
  | { type: "sendExpired" }
  /** The RPC accepted it. */
  | { type: "sent"; signature: string }
  /** The send failed without saying whether it reached Solana: confirm its status before anything else. */
  | { type: "sendUncertain"; signature: string }
  /** Solana refused it before it ran (preflight): nothing was sent. */
  | { type: "sendFailed"; message: string }
  | { type: "landed" }
  | { type: "reverted" }
  | { type: "recorded" }
  | { type: "recordStalled" }
  | { type: "retryRecord" };

export function startFlow(flow: FlowName): FlowState {
  return { flow, excludeDexes: [], submitted: [], phase: "quoting" };
}

/** What a transaction that reverted on-chain means for this flow. */
export function revertedMessage(flow: FlowName): string {
  return flow === "withdraw"
    ? "Nothing changed: Solana reverted the transaction. Its network fee was still paid."
    : "Nothing changed: Solana reverted the whole transaction, so neither leg executed. Its network fee was still paid.";
}

export const NOT_LANDED_MESSAGE = "It didn't reach Solana before its quote expired, so nothing changed. Get a fresh quote to try again.";

const keep = (s: FlowState) => ({ flow: s.flow, excludeDexes: s.excludeDexes, submitted: s.submitted });
const to = (s: FlowState, phase: Phase): FlowState => ({ ...keep(s), ...phase });

/** A DEX to route around, once, up to the routes' limit. */
export function withExcludedDex(list: readonly string[], dex: string | undefined): string[] {
  if (!dex || list.includes(dex) || list.length >= MAX_EXCLUDED_DEXES) return [...list];
  return [...list, dex];
}

/** Blocked before anything was sent; a failing pool is routed around on Try again. */
function block(s: FlowState, f: { kind: HedgeFailureKind | "error"; message: string; reason?: SimulationReason; excludeDex?: string }): FlowState {
  const excludeDexes = f.reason === "routeFailed" && s.flow !== "withdraw" ? withExcludedDex(s.excludeDexes, f.excludeDex) : s.excludeDexes;
  return to({ ...s, excludeDexes }, { phase: "blocked", kind: f.kind, message: f.message, ...(f.reason ? { reason: f.reason } : {}) });
}

/** Sent: confirm it, unless this signature was already sent from here. */
function sending(s: FlowState, signature: string): FlowState {
  if (s.phase !== "signing" || s.submitted.includes(signature)) return s;
  return { flow: s.flow, excludeDexes: s.excludeDexes, submitted: [...s.submitted, signature], phase: "confirming", build: s.build, signature };
}

export function hedgeFlow(state: FlowState, event: FlowEvent): FlowState {
  const s = state;
  switch (event.type) {
    case "quoted": {
      if (s.phase !== "quoting" && s.phase !== "refreshing") return s;
      const { result } = event;
      if (result.ok) {
        if (result.flow !== s.flow) return s;
        // A fresh build after Sign goes straight to the last check; it isn't previewed again.
        return to(s, s.phase === "refreshing" ? { phase: "checking", build: result } : { phase: "preview", build: result });
      }
      if (result.kind === "expired") return to(s, { phase: s.phase, notice: EXPIRED_NOTICE });
      return block(s, { ...result, ...simulationDetail(result) });
    }
    case "quoteFailed":
      return s.phase === "quoting" || s.phase === "refreshing" ? block(s, { kind: "error", message: event.message }) : s;
    case "expired":
      return s.phase === "preview" ? to(s, { phase: "quoting", notice: EXPIRED_NOTICE }) : s;
    case "requote":
      // A failed transaction's status is already known (reverted, or expired without landing) before Try again shows.
      return s.phase === "blocked" || s.phase === "failed" || s.phase === "preview" ? to(s, { phase: "quoting" }) : s;
    case "sign":
      // A fresh quote, Phoenix data and blockhash, then one more simulation of that exact transaction, before the wallet opens.
      return s.phase === "preview" ? to(s, { phase: "refreshing", build: s.build }) : s;
    case "checked":
      return s.phase === "checking" ? to(s, { phase: "signing", build: s.build }) : s;
    case "checkFailed":
      if (s.phase !== "checking") return s;
      if (event.expired) return to(s, { phase: "quoting", notice: EXPIRED_NOTICE });
      return block(s, { kind: "simulation", message: `${event.message} ${WALLET_NOT_OPENED}`, reason: event.reason, excludeDex: event.excludeDex });
    case "signedTooLate":
      return s.phase === "signing" ? to(s, { phase: "quoting", notice: SIGNED_TOO_LATE_NOTICE }) : s;
    case "rejected":
      return s.phase === "signing" ? to(s, { phase: "preview", build: s.build, notice: CANCELLED_MESSAGE }) : s;
    case "sendExpired":
      if (s.phase === "signing") return to(s, { phase: "quoting", notice: EXPIRED_NOTICE });
      // Sent, but its blockhash expired before it landed: nothing changed.
      return s.phase === "confirming" ? to(s, { phase: "failed", message: NOT_LANDED_MESSAGE, signature: s.signature }) : s;
    case "sent":
    case "sendUncertain":
      return sending(s, event.signature);
    case "sendFailed":
      return s.phase === "signing" ? to(s, { phase: "failed", message: event.message }) : s;
    case "landed":
      return s.phase === "confirming" ? to(s, { phase: "recording", build: s.build, signature: s.signature, stalled: false }) : s;
    case "reverted":
      return s.phase === "confirming" ? to(s, { phase: "failed", message: revertedMessage(s.flow), signature: s.signature }) : s;
    case "recordStalled":
      return s.phase === "recording" ? to(s, { ...s, stalled: true }) : s;
    case "retryRecord":
      return s.phase === "recording" && s.stalled ? to(s, { ...s, stalled: false }) : s;
    case "recorded":
      return s.phase === "recording" ? to(s, { phase: "done", signature: s.signature }) : s;
  }
}

// ---------------------------------------------------------------------------
// Requests

export type FlowParams = { symbol: string; amountUsd: number; leverage: number };

/** The build to fetch, or null when this phase builds nothing. */
export function buildRequest(state: FlowState, wallet: string, params: FlowParams): { endpoint: string; body: Record<string, unknown> } | null {
  if (state.phase !== "quoting" && state.phase !== "refreshing") return null;
  const { symbol, amountUsd, leverage } = params;
  const exclude = state.flow !== "withdraw" && state.excludeDexes.length > 0 ? { excludeDexes: state.excludeDexes } : {};
  const body: Record<FlowName, Record<string, unknown>> = {
    open: { wallet, symbol, amountUsd, leverage, ...exclude },
    close: { wallet, symbol, ...exclude },
    withdraw: { wallet },
  };
  return { endpoint: FLOW_ENDPOINT[state.flow], body: body[state.flow] };
}

/** /api/hedge/simulate's body for the build in the last check: an open re-reads Phoenix's leverage limit and funding. */
export function checkRequest(state: FlowState): Record<string, unknown> | null {
  if (state.phase !== "checking") return null;
  const { build } = state;
  const base = { transaction: build.transaction, legs: build.legs, flow: state.flow, step: build.flow, quotedAt: build.quotedAt };
  if (build.flow === "open") {
    const q = build.quote;
    return { ...base, hedge: { symbol: q.symbol, amountUsd: q.notionalUsd, leverage: q.leverage } };
  }
  return base;
}

/** POST /api/hedges' body for the landed transaction, or null when there's nothing to record (or it stalled). */
export function recordRequest(state: FlowState): Record<string, unknown> | null {
  if (state.phase !== "recording" || state.stalled) return null;
  const { build } = state;
  return {
    signature: state.signature,
    step: build.flow,
    // Withdrawals aren't tied to a market.
    symbol: build.flow === "withdraw" ? "USDC" : build.quote.symbol.toUpperCase(),
    ...(build.flow === "open" ? { leverage: build.quote.leverage } : {}),
  };
}

/** The signature took too long in the wallet, or outlived its quote: don't send it. */
export function signedTooLate(input: { openedAt: number; now: number; expiresAt: number }): boolean {
  return input.now - input.openedAt > WALLET_MAX_MS || input.now > input.expiresAt + QUOTE_TTL_MS;
}

// ---------------------------------------------------------------------------
// Words

/** "Open the SOL hedge", "Close the SOL hedge", "Withdraw USDC from Phoenix". */
export function flowTitle(flow: FlowName, symbol: string): string {
  switch (flow) {
    case "open":
      return `Open the ${symbol} hedge`;
    case "close":
      return `Close the ${symbol} hedge`;
    case "withdraw":
      return "Withdraw USDC from Phoenix";
  }
}

/** What a legacy unhedged holding means: an earlier two-signature hedge left the coin without its short. */
export function unhedgedMessage(state: "spotOnly" | "closing", held: string): string {
  return state === "spotOnly"
    ? `You hold ${held} without a short, from an earlier two-signature hedge. Price moves affect it.`
    : `This hedge's short was closed earlier, and you still hold ${held}. Price moves affect it.`;
}

const PHASE_STATUS: Record<Phase["phase"], string> = {
  quoting: "Getting a live quote…",
  preview: "Ready to sign",
  refreshing: "Getting a fresh quote…",
  checking: "Simulating the final transaction before your wallet opens…",
  signing: "Waiting for your signature…",
  confirming: "Sent. Waiting for Solana to confirm…",
  recording: "Confirmed. Saving it to your Portfolio…",
  blocked: "Not sent",
  failed: "Didn't go through",
  done: "Done",
};

/** The transaction's status in a few words. */
export function flowStatus(state: FlowState): string {
  return state.phase === "recording" && state.stalled ? "Confirmed. FundFlow can't see it yet." : PHASE_STATUS[state.phase];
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

/** A build route's answer for `flow`, or null for anything that isn't one (an error page, a bare { error }, another flow's quote). */
export function parseBuildResponse(flow: FlowName, body: unknown): FlowBuild | HedgeFailure | null {
  if (!isRecord(body)) return null;
  if (body.ok === true) {
    const { transaction, legs, lastValidBlockHeight, expiresAt, quotedAt, quote } = body;
    if (typeof transaction !== "string" || typeof lastValidBlockHeight !== "string" || typeof expiresAt !== "number") return null;
    if (!Array.isArray(legs) || !isRecord(quote) || typeof quote[QUOTE_KEY[flow]] !== "string") return null;
    if (quotedAt !== undefined && typeof quotedAt !== "number") return null;
    // Our own route built the quote; its fields are typed there. A build without quotedAt was quoted one TTL before it expires.
    return { ...body, flow, quotedAt: quotedAt ?? expiresAt - QUOTE_TTL_MS } as FlowBuild;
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

/** Solana refused the transaction in its preflight simulation, before running it: it never reached the chain. */
export function isPreflightRefusal(error: unknown): boolean {
  return errorChain(error).some(({ message }) => /simulation failed|preflight|Transaction simulation/i.test(message));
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
