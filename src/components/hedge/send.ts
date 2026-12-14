"use client";

import { getBase58Decoder } from "@solana/kit";
import { VersionedTransaction, type Connection } from "@solana/web3.js";

import { confirmationOutcome } from "@/lib/hedge-flow";

const POLL_MS = 1_500;

export function transactionFromBase64(base64: string): VersionedTransaction {
  return VersionedTransaction.deserialize(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
}

/** The fee payer's signature in base58: the transaction's id, known before it's sent. */
export function signatureOf(signed: VersionedTransaction): string {
  return getBase58Decoder().decode(signed.signatures[0]);
}

/**
 * Polls a sent (or possibly sent) transaction through /api/rpc (no websocket)
 * until it lands, is reverted on-chain, or its blockhash expires without it
 * landing. A poll the RPC doesn't answer is tried again: the outcome is only
 * ever read from the chain.
 */
export async function waitForConfirmation(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
  signal: AbortSignal
): Promise<"landed" | "reverted" | "expired"> {
  while (!signal.aborted) {
    const poll = await Promise.all([connection.getSignatureStatuses([signature]), connection.getBlockHeight("confirmed")]).catch(() => null);
    if (poll) {
      const [statuses, blockHeight] = poll;
      const outcome = confirmationOutcome({ status: statuses.value[0], blockHeight, lastValidBlockHeight });
      if (outcome !== "pending") return outcome;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new DOMException("Stopped waiting", "AbortError");
}
