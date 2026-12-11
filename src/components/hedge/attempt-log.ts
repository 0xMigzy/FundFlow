"use client";

import type { Built, FlowName, HedgeStep } from "@/lib/hedge-flow";

export type HedgeAttemptEvent =
  | "walletOpened"
  | "signed"
  | "sent"
  | "landed"
  | "reverted"
  | "rejected"
  | "signedTooLate"
  | "sendFailed"
  | "sendExpired";

const ERROR_MAX = 300;

const count = (quote: unknown, key: "bytes" | "accounts"): number | undefined => {
  if (typeof quote !== "object" || quote === null || !(key in quote)) return undefined;
  const value = (quote as Record<string, unknown>)[key];
  return typeof value === "number" ? value : undefined;
};

/**
 * What happened to one signature of a hedge, to the console and /api/hedge/log.
 * Only sizes, timings, the signature and a short error: never the transaction or a key.
 */
export function logHedgeAttempt(entry: {
  flow: FlowName;
  step: HedgeStep;
  event: HedgeAttemptEvent;
  build: Built<unknown>;
  signature?: string;
  error?: unknown;
}): void {
  const { flow, step, event, build, signature, error } = entry;
  const message = error === undefined ? undefined : (error instanceof Error ? error.message : String(error)).slice(0, ERROR_MAX);
  const line = {
    flow,
    step,
    event,
    quoteAgeMs: Math.max(0, Date.now() - build.quotedAt),
    ...(signature ? { signature } : {}),
    ...(message ? { error: message } : {}),
    ...(count(build.quote, "bytes") !== undefined ? { bytes: count(build.quote, "bytes") } : {}),
    ...(count(build.quote, "accounts") !== undefined ? { accounts: count(build.quote, "accounts") } : {}),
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
