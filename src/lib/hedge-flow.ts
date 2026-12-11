// A one-click transaction (open or close a hedge) as the browser sees it:
// quote → preview → sign → send → confirm, with every way out. Pure, so each
// step and error is testable. `Q` is the preview's quote.
import type { HedgeFailure, HedgeFailureKind } from "@/lib/hedge";
import type { Leg } from "@/lib/hedge-tx";

export const CANCELLED_MESSAGE = "Cancelled. Nothing was sent.";
export const REVERTED_MESSAGE = "Nothing changed: both legs were reverted.";
export const EXPIRED_NOTICE = "The quote expired, so here's a fresh one.";
export const WALLET_NOT_OPENED = "Your wallet wasn't opened.";
export const SIGNED_TOO_LATE_NOTICE = "You were in your wallet for a while, so here's a fresh quote. Nothing was sent; sign again.";
/** A signature that took longer than this in the wallet isn't sent: its quote is stale. */
export const WALLET_MAX_MS = 25_000;
/** Server QUOTE_TTL_MS: a quote's lifetime, used when a build doesn't say when it was quoted. */
export const QUOTE_TTL_MS = 30_000;

/** Which one-click transaction this is, for the attempt log. */
export type HedgeFlowName = "standard-open" | "efficient-open" | "standard-close" | "efficient-close";
/** Why a simulation failed, as /api/hedge/simulate and a build's simulation refusal say. */
export type SimulationReason = "priceMoved" | "routeFailed" | "positionChanged" | "funds" | "expired" | "other";
const SIMULATION_REASONS: readonly SimulationReason[] = ["priceMoved", "routeFailed", "positionChanged", "funds", "expired", "other"];

/** A built, checked, unsigned transaction and what its preview shows. */
export type Built<Q = unknown> = { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quotedAt: number; quote: Q };
export type BuildResult<Q = unknown> = Built<Q> | HedgeFailure;

export type HedgeFlowState<Q = unknown> =
  | { step: "quoting"; notice?: string }
  | { step: "preview"; build: Built<Q>; notice?: string }
  | { step: "blocked"; kind: HedgeFailureKind | "error"; message: string; reason?: SimulationReason; excludeDex?: string }
  | { step: "refreshing"; build: Built<Q> }
  | { step: "checking"; build: Built<Q> }
  | { step: "signing"; build: Built<Q> }
  | { step: "confirming"; build: Built<Q>; signature: string }
  | { step: "done"; signature: string }
  | { step: "failed"; message: string; signature?: string };

export type HedgeFlowEvent<Q = unknown> =
  | { type: "quoted"; result: BuildResult<Q> }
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
  | { type: "reverted" };

export function hedgeFlow<Q>(state: HedgeFlowState<Q>, event: HedgeFlowEvent<Q>): HedgeFlowState<Q> {
  switch (event.type) {
    case "quoted": {
      if (state.step !== "quoting" && state.step !== "refreshing") return state;
      const { result } = event;
      // A fresh build on Sign goes straight to the last check; it isn't previewed again.
      if (result.ok) return state.step === "refreshing" ? { step: "checking", build: result } : { step: "preview", build: result };
      if (result.kind === "expired") return { step: "quoting", notice: EXPIRED_NOTICE };
      return { step: "blocked", kind: result.kind, message: result.message, ...simulationDetail(result) };
    }
    case "quoteFailed":
      return state.step === "quoting" || state.step === "refreshing" ? { step: "blocked", kind: "error", message: event.message } : state;
    case "expired":
      return state.step === "preview" ? { step: "quoting", notice: EXPIRED_NOTICE } : state;
    case "requote":
      return state.step === "blocked" || state.step === "failed" || state.step === "preview" ? { step: "quoting" } : state;
    case "sign":
      // A fresh quote, Phoenix data and blockhash, then one more simulation of that exact transaction, before the wallet opens.
      return state.step === "preview" ? { step: "refreshing", build: state.build } : state;
    case "checked":
      return state.step === "checking" ? { step: "signing", build: state.build } : state;
    case "checkFailed":
      if (state.step !== "checking") return state;
      if (event.expired) return { step: "quoting", notice: EXPIRED_NOTICE };
      return {
        step: "blocked",
        kind: "simulation",
        message: `${event.message} ${WALLET_NOT_OPENED}`,
        reason: event.reason,
        ...(event.excludeDex ? { excludeDex: event.excludeDex } : {}),
      };
    case "signedTooLate":
      return state.step === "signing" ? { step: "quoting", notice: SIGNED_TOO_LATE_NOTICE } : state;
    case "rejected":
      return state.step === "signing" ? { step: "preview", build: state.build, notice: CANCELLED_MESSAGE } : state;
    case "sendExpired":
      return state.step === "signing" || state.step === "confirming" ? { step: "quoting", notice: EXPIRED_NOTICE } : state;
    case "sent":
      return state.step === "signing" ? { step: "confirming", build: state.build, signature: event.signature } : state;
    case "sendFailed":
      return state.step === "signing" ? { step: "failed", message: event.message } : state;
    case "landed":
      return state.step === "confirming" ? { step: "done", signature: state.signature } : state;
    case "reverted":
      return state.step === "confirming" ? { step: "failed", message: REVERTED_MESSAGE, signature: state.signature } : state;
  }
}

const isReason = (value: unknown): value is SimulationReason => SIMULATION_REASONS.includes(value as SimulationReason);

/** A simulation refusal's reason and failing DEX, when the server gave them. */
function simulationDetail(body: Record<string, unknown>): { reason?: SimulationReason; excludeDex?: string } {
  return {
    ...(isReason(body.reason) ? { reason: body.reason } : {}),
    ...(typeof body.excludeDex === "string" && body.excludeDex ? { excludeDex: body.excludeDex } : {}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** /api/hedge or /api/hedge/close's answer, or null for anything that isn't one (an error page, a bare { error }). */
export function parseHedgeResponse<Q>(body: unknown): BuildResult<Q> | null {
  if (!isRecord(body)) return null;
  if (body.ok === true) {
    const { transaction, legs, lastValidBlockHeight, expiresAt, quotedAt, quote } = body;
    if (typeof transaction !== "string" || typeof lastValidBlockHeight !== "string" || typeof expiresAt !== "number") return null;
    if (!Array.isArray(legs)) return null;
    if (!isRecord(quote) || !isRecord(quote.spot) || !isRecord(quote.short)) return null;
    if (quotedAt !== undefined && typeof quotedAt !== "number") return null;
    // Our own route built the quote; its fields are typed there. An older build without quotedAt was quoted one TTL before it expires.
    return { ...body, quotedAt: quotedAt ?? expiresAt - QUOTE_TTL_MS } as Built<Q>;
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
