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
 * Returns the USDC that would come back and the raw token units bought. Waits
 * after each call to stay under Jupiter's rate limit, so batches can call it back to back.
 */
export async function spotRoundTrip(mint: string, amountUsd: number): Promise<{ returnedUsd: number; tokensBought: string }> {
  const usdcIn = BigInt(Math.round(amountUsd * 10 ** USDC_DECIMALS));
  const tokens = await quote(USDC_MINT, mint, usdcIn);
  const usdcOut = await quote(mint, USDC_MINT, tokens);
  return { returnedUsd: Number(usdcOut) / 10 ** USDC_DECIMALS, tokensBought: tokens.toString() };
}

// Jupiter Tokens API v2: up to 100 comma-separated mints per search.
// https://developers.jup.ag/docs/tokens/index.md
const TOKENS_URL = "https://api.jup.ag/tokens/v2/search";
const TOKENS_PER_SEARCH = 100;

const tokenSchema = z.object({
  id: z.string(),
  decimals: z.number().int().nonnegative(),
  isVerified: z.boolean().nullable().optional(),
  audit: z.object({ isSus: z.boolean().nullable().optional() }).nullable().optional(),
});

export type JupiterToken = { decimals: number; /** Verified by Jupiter and not flagged suspicious. */ verified: boolean };

/** Jupiter's listing for each mint it knows, keyed by mint. Mints Jupiter doesn't know are absent. */
export async function getJupiterTokens(mints: readonly string[]): Promise<Map<string, JupiterToken>> {
  const apiKey = process.env.JUPITER_API_KEY;
  const found = new Map<string, JupiterToken>();
  const unique = [...new Set(mints)];
  for (let i = 0; i < unique.length; i += TOKENS_PER_SEARCH) {
    const query = unique.slice(i, i + TOKENS_PER_SEARCH).join(",");
    const res = await fetch(`${TOKENS_URL}?${new URLSearchParams({ query })}`, {
      headers: apiKey ? { "x-api-key": apiKey } : {},
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Jupiter tokens search returned ${res.status}`);
    for (const t of z.array(tokenSchema).parse(await res.json())) {
      found.set(t.id, { decimals: t.decimals, verified: t.isVerified === true && t.audit?.isSus !== true });
    }
    await sleep(apiKey ? KEYED_GAP_MS : KEYLESS_GAP_MS);
  }
  return found;
}

/**
 * Jupiter Swap V2 /build: a live USDC → `outputMint` quote as raw instructions
 * (https://developers.jup.ag/docs/api-reference/swap/build.md). v0 with lookup
 * tables; `maxAccounts` keeps the route small enough to share a transaction.
 */
export async function fetchJupiterBuild(input: {
  outputMint: string;
  usdcUnits: bigint;
  taker: string;
  maxAccounts: number;
  slippageBps: number;
}): Promise<unknown> {
  const apiKey = process.env.JUPITER_API_KEY;
  const params = new URLSearchParams({
    inputMint: USDC_MINT,
    outputMint: input.outputMint,
    amount: input.usdcUnits.toString(),
    taker: input.taker,
    slippageBps: String(input.slippageBps),
    maxAccounts: String(input.maxAccounts),
    transactionVersion: "0",
  });
  const res = await fetch(`${BASE_URL}/build?${params}`, {
    headers: apiKey ? { "x-api-key": apiKey } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return res.json();
  const body = z.object({ error: z.string() }).safeParse(await res.json().catch(() => null));
  throw new JupiterBuildError(res.status, body.success ? body.data.error : null);
}

export class JupiterBuildError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null
  ) {
    super(`Jupiter /build returned ${status}${reason ? `: ${reason}` : ""}`);
  }
}
