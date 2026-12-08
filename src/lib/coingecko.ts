import "server-only";

import { cacheLife } from "next/cache";
import { z } from "zod";

const DEFAULT_BASE_URL = "https://pro-api.coingecko.com/api/v3";

const marketsSchema = z.array(z.object({ id: z.string(), image: z.url() }));

function client() {
  const apiKey = process.env.COINGECKO_API_KEY;
  if (!apiKey) return null;
  const baseUrl = process.env.COINGECKO_BASE_URL || DEFAULT_BASE_URL;
  // Paid plans authenticate on pro-api.coingecko.com, the free Demo plan on api.coingecko.com.
  const header = new URL(baseUrl).hostname.startsWith("pro-api.")
    ? "x-cg-pro-api-key"
    : "x-cg-demo-api-key";
  return { baseUrl, headers: { [header]: apiKey } };
}

/**
 * Logo URL for a CoinGecko coin id (the `image` field of /coins/markets).
 * Returns null when no API key is configured; throws when the request fails so
 * a failure is not cached.
 */
export async function getCoinImageUrl(coinId: string): Promise<string | null> {
  "use cache";
  cacheLife("days");

  const api = client();
  if (!api) return null;

  const url = `${api.baseUrl}/coins/markets?vs_currency=usd&ids=${encodeURIComponent(coinId)}`;
  const res = await fetch(url, {
    headers: api.headers,
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`CoinGecko /coins/markets returned ${res.status}`);

  const coin = marketsSchema.parse(await res.json()).find((c) => c.id === coinId);
  return coin?.image ?? null;
}
