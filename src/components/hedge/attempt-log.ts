"use client";

import type { FlowBuild } from "@/lib/hedge-flow";

export type HedgeAttemptEvent =
  | "walletOpened"
  | "signed"
  | "sent"
  | "landed"
  | "reverted"
  | "rejected"
  | "signedTooLate"
  | "sendFailed"
  | "sendUncertain"
  | "sendExpired";

const ERROR_MAX = 300;

/**
 * What happened to a hedge's transaction (open, close or withdraw), to the console and /api/hedge/log.
 * Only sizes, timings, the signature and a short error: never the transaction, a wallet or a key.
 */
export function logHedgeAttempt(entry: { event: HedgeAttemptEvent; build: FlowBuild; signature?: string; error?: unknown }): void {
  const { event, build, signature, error } = entry;
  const { bytes, accounts, staticAccounts, lookupAccounts } = build.quote;
  const message = error === undefined ? undefined : (error instanceof Error ? error.message : String(error)).slice(0, ERROR_MAX);
  const line = {
    flow: build.flow,
    event,
    quoteAgeMs: Math.max(0, Date.now() - build.quotedAt),
    ...(signature ? { signature } : {}),
    ...(message ? { error: message } : {}),
    bytes,
    accounts,
    staticAccounts,
    lookupAccounts,
  };
  console.info("hedge.attempt", line);
  try {
    fetch("/api/hedge/log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(line),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Logging never gets in the way of the transaction.
  }
}
