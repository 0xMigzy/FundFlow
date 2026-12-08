import "server-only";

import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

// Jupiter Swap API v2. Without a key, calls are limited to 0.5 per second.
// https://developers.jup.ag/docs/swap/order-and-execute.md
const BASE_URL = "https://api.jup.ag/swap/v2";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_DECIMALS = 6;
const KEYLESS_GAP_MS = 2_100;
const KEYED_GAP_MS = 1_100;

const orderSchema = z.object({
  inAmount: z.string(),
  outAmount: z.string(),
  errorMessage: z.string().nullable().optional(),
});

async function quote(inputMint: string, outputMint: string, amount: bigint) {
  const apiKey = process.env.JUPITER_API_KEY;
  const params = new URLSearchParams({ inputMint, outputMint, amount: amount.toString() });
  const res = await fetch(`${BASE_URL}/order?${params}`, {
    headers: apiKey ? { "x-api-key": apiKey } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Jupiter /order returned ${res.status}`);
  const order = orderSchema.parse(await res.json());
  if (order.errorMessage) throw new Error(`Jupiter /order: ${order.errorMessage}`);
  await sleep(apiKey ? KEYED_GAP_MS : KEYLESS_GAP_MS);
  return BigInt(order.outAmount);
}

/**
 * Buys `amountUsd` of a Solana token with USDC and sells it straight back, using
 * live Jupiter quotes (price impact and Jupiter's fee included both ways).
 * Returns the USDC that would come back. Waits after each call to stay under
 * Jupiter's rate limit, so batches can call it back to back.
 */
export async function spotRoundTripReturnUsd(mint: string, amountUsd: number): Promise<number> {
  const usdcIn = BigInt(Math.round(amountUsd * 10 ** USDC_DECIMALS));
  const tokens = await quote(USDC_MINT, mint, usdcIn);
  const usdcOut = await quote(mint, USDC_MINT, tokens);
  return Number(usdcOut) / 10 ** USDC_DECIMALS;
}
