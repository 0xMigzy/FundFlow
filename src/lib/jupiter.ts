import "server-only";

import { cacheLife } from "next/cache";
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
  /** A fraction despite its name (0.0006 = 0.06%), as a decimal string. */
  priceImpactPct: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
});

/** One /order quote without a taker: no transaction, just the route's amounts. */
async function order(inputMint: string, outputMint: string, amount: bigint) {
  const apiKey = process.env.JUPITER_API_KEY;
  const params = new URLSearchParams({ inputMint, outputMint, amount: amount.toString() });
  const res = await fetch(`${BASE_URL}/order?${params}`, {
    headers: apiKey ? { "x-api-key": apiKey } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Jupiter /order returned ${res.status}`);
  const parsed = orderSchema.parse(await res.json());
  if (parsed.errorMessage) throw new Error(`Jupiter /order: ${parsed.errorMessage}`);
  return parsed;
}

async function quote(inputMint: string, outputMint: string, amount: bigint) {
  const { outAmount } = await order(inputMint, outputMint, amount);
  await sleep(process.env.JUPITER_API_KEY ? KEYED_GAP_MS : KEYLESS_GAP_MS);
  return BigInt(outAmount);
}

/** What `amountUsd` of USDC buys of a token on Jupiter now: raw units out and the price impact as a fraction (null when Jupiter gives none). */
export async function jupiterBuyQuote(mint: string, amountUsd: number): Promise<{ tokensOut: string; priceImpactPct: number | null }> {
  const { outAmount, priceImpactPct } = await order(USDC_MINT, mint, BigInt(Math.round(amountUsd * 10 ** USDC_DECIMALS)));
  const impact = priceImpactPct == null ? NaN : Number(priceImpactPct);
  return { tokensOut: outAmount, priceImpactPct: Number.isFinite(impact) ? impact : null };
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
 * Jupiter Swap V2 /build: a live `inputMint` → `outputMint` quote as raw instructions
 * (https://developers.jup.ag/docs/api-reference/swap/build.md). v0 with lookup
 * tables; `maxAccounts` caps the route's accounts so the step fits one
 * transaction, and the response's routePlan says whether the route is direct.
 * `excludeDexes`: Jupiter's DEX labels (getJupiterDexLabels) the route must not use.
 */
export async function fetchJupiterBuild(input: {
  inputMint: string;
  outputMint: string;
  amountUnits: bigint;
  taker: string;
  maxAccounts: number;
  slippageBps: number;
  excludeDexes?: readonly string[];
}): Promise<unknown> {
  const apiKey = process.env.JUPITER_API_KEY;
  const params = new URLSearchParams({
    inputMint: input.inputMint,
    outputMint: input.outputMint,
    amount: input.amountUnits.toString(),
    taker: input.taker,
    slippageBps: String(input.slippageBps),
    maxAccounts: String(input.maxAccounts),
    transactionVersion: "0",
  });
  if (input.excludeDexes?.length) params.set("excludeDexes", input.excludeDexes.join(","));
  const res = await fetch(`${BASE_URL}/build?${params}`, {
    headers: apiKey ? { "x-api-key": apiKey } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return res.json();
  const body = z.object({ error: z.string() }).safeParse(await res.json().catch(() => null));
  throw new JupiterBuildError(res.status, body.success ? body.data.error : null);
}

/**
 * Jupiter's DEX label for each program id it routes through ("whirLb…" →
 * "Whirlpool"), the names /build's `excludeDexes` takes. Cached for days: the
 * list only changes when Jupiter adds a DEX.
 */
export async function getJupiterDexLabels(): Promise<Record<string, string>> {
  "use cache";
  cacheLife("days");
  const apiKey = process.env.JUPITER_API_KEY;
  const res = await fetch(`${BASE_URL}/program-id-to-label`, {
    headers: apiKey ? { "x-api-key": apiKey } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Jupiter program-id-to-label returned ${res.status}`);
  return z.record(z.string(), z.string()).parse(await res.json());
}

export class JupiterBuildError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null
  ) {
    super(`Jupiter /build returned ${status}${reason ? `: ${reason}` : ""}`);
  }
}

// Jupiter Price API v3: up to 50 mints per call, dollars per token.
// https://developers.jup.ag/docs/price/v3.md
const PRICE_URL = "https://api.jup.ag/price/v3";
const priceSchema = z.record(z.string(), z.object({ usdPrice: z.number() }).nullable());

/** Dollar price per token for each mint Jupiter prices; others are absent. */
export async function fetchJupiterPrices(mints: readonly string[]): Promise<Record<string, number>> {
  const unique = [...new Set(mints)];
  if (unique.length === 0) return {};
  const apiKey = process.env.JUPITER_API_KEY;
  const res = await fetch(`${PRICE_URL}?${new URLSearchParams({ ids: unique.slice(0, 50).join(",") })}`, {
    headers: apiKey ? { "x-api-key": apiKey } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Jupiter price returned ${res.status}`);
  const prices: Record<string, number> = {};
  for (const [mint, p] of Object.entries(priceSchema.parse(await res.json()))) if (p) prices[mint] = p.usdPrice;
  return prices;
}
