import "server-only";

import { z } from "zod";

/** A failure the person can act on or wait out, with a message fit to show them. */
export class PlainError extends Error {}

/**
 * One JSON-RPC call to SOLANA_RPC_URL (server only), answers as plain JSON:
 * numbers stay numbers, the shape the hedge code and its recorded fixtures use.
 */
export async function rpcCall<T>(method: string, params: unknown[], schema: z.ZodType<T>): Promise<T> {
  const url = process.env.SOLANA_RPC_URL;
  if (!url) throw new PlainError("Solana RPC isn't configured.");
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 429) throw new PlainError("Solana RPC is busy. Try again in a moment.");
  if (!res.ok) throw new Error(`${method}: RPC returned ${res.status}`);
  const body = z.object({ result: z.unknown().optional(), error: z.object({ message: z.string() }).optional() }).parse(await res.json());
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return schema.parse(body.result);
}
