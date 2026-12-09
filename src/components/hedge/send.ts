"use client";

import { VersionedTransaction, type Connection } from "@solana/web3.js";

import { confirmationOutcome } from "@/lib/hedge-flow";

const POLL_MS = 1_500;

export function transactionFromBase64(base64: string): VersionedTransaction {
  return VersionedTransaction.deserialize(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
}

/**
 * Polls a sent transaction through /api/rpc (no websocket) until it lands, is
 * reverted on-chain, or its blockhash expires without it landing.
 */
export async function waitForConfirmation(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
  signal: AbortSignal
): Promise<"landed" | "reverted" | "expired"> {
  while (!signal.aborted) {
    const [statuses, blockHeight] = await Promise.all([
      connection.getSignatureStatuses([signature]),
      connection.getBlockHeight("confirmed"),
    ]);
    const outcome = confirmationOutcome({ status: statuses.value[0], blockHeight, lastValidBlockHeight });
    if (outcome !== "pending") return outcome;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new DOMException("Stopped waiting", "AbortError");
}
