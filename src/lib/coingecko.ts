import "server-only";

import { cacheLife } from "next/cache";
import { z } from "zod";

import { SOLANA_VENUE_IDS, VENUE_IDS } from "@/lib/venues";

const DEFAULT_BASE_URL = "https://pro-api.coingecko.com/api/v3";
const PAGE_SIZE = 250;
/** CoinGecko lists about 1,300 perps on the busiest venue; 12 pages is plenty per venue group. */
const MAX_PAGES = 20;

function client() {
  const baseUrl = process.env.COINGECKO_BASE_URL || DEFAULT_BASE_URL;
  const apiKey = process.env.COINGECKO_API_KEY;
  const host = new URL(baseUrl).hostname;
  // The paid API (pro-api.) needs a key; the public API (api.) works with a Demo
  // key or, rate-limited, without one.
  if (!apiKey && host.startsWith("pro-api.")) return null;
  const headers: Record<string, string> = {};
  if (apiKey) headers[host.startsWith("pro-api.") ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = apiKey;
  return { baseUrl, headers };
}

export class CoinGeckoUnavailableError extends Error {}

async function get<T>(path: string, params: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
  const api = client();
  if (!api) throw new CoinGeckoUnavailableError("CoinGecko API key is not configured");
  const url = `${api.baseUrl}${path}?${new URLSearchParams(params)}`;
  const res = await fetch(url, { headers: api.headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new CoinGeckoUnavailableError(`CoinGecko ${path} returned ${res.status}`);
  return schema.parse(await res.json());
}

// ---------------------------------------------------------------------------
// Derivatives

const tickerSchema = z.object({
  symbol: z.string(),
  index_id: z.string().nullable(),
  coin_id: z.string().nullable(),
  rwa_id: z.string().nullable().optional(),
  exchange_id: z.string(),
  contract_type: z.string(),
  price: z.string().nullable(),
  spread: z.number().nullable(),
  funding_rate: z.number().nullable(),
  open_interest: z.number().nullable(),
  volume_24h: z.number().nullable(),
  // Null for some venues (Backpack); FundFlow doesn't gate on it.
  last_traded_at: z.number().nullable().optional(),
});

export type PerpTicker = {
  venueId: string;
  symbol: string;
  indexId: string | null;
  coinId: string | null;
  rwaId: string | null;
  /** CoinGecko funding rate: percent per the venue's funding interval. */
  fundingRatePercent: number;
  /** Bid-ask spread in percent, when the venue reports it. */
  spreadPercent: number | null;
  openInterestUsd: number;
  volume24hUsd: number;
  /** Last traded price of the perp; null when CoinGecko has none. */
  priceUsd: number | null;
};

/** Every perpetual with a funding rate on these venues, straight from CoinGecko (no cache). */
async function fetchPerpTickers(exchangeIds: readonly string[]): Promise<PerpTicker[]> {
  const tickers: PerpTicker[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const rows = await get(
      "/derivatives",
      {
        exchange_ids: exchangeIds.join(","),
        contract_type: "perpetual",
        per_page: String(PAGE_SIZE),
        page: String(page),
      },
      z.array(tickerSchema)
    );
    for (const t of rows) {
      if (t.contract_type !== "perpetual" || t.funding_rate === null) continue;
      tickers.push({
        venueId: t.exchange_id,
        symbol: t.symbol,
        indexId: t.index_id,
        coinId: t.coin_id,
        rwaId: t.rwa_id ?? null,
        fundingRatePercent: t.funding_rate,
        spreadPercent: t.spread,
        openInterestUsd: t.open_interest ?? 0,
        volume24hUsd: t.volume_24h ?? 0,
        priceUsd: t.price === null ? null : Number(t.price),
      });
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return tickers;
}

/** Every perpetual on the Solana venues, straight from CoinGecko (no cache). */
export function fetchSolanaPerpTickers(): Promise<PerpTicker[]> {
  return fetchPerpTickers(SOLANA_VENUE_IDS);
}

/** Venues per /derivatives request when reading every other venue: 13,000 tickers at 250 a page. */
const VENUES_PER_GROUP = 5;

/**
 * Perpetuals on the 30 non-Solana venues, refreshed every 10 minutes: about 52
 * pages of 250, read in parallel groups. The hourly cron reuses this cache.
 */
export async function getOtherPerpTickers(): Promise<{ tickers: PerpTicker[]; fetchedAt: number }> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  const ids = VENUE_IDS.filter((id) => !SOLANA_VENUE_IDS.includes(id));
  const groups: string[][] = [];
  for (let i = 0; i < ids.length; i += VENUES_PER_GROUP) groups.push(ids.slice(i, i + VENUES_PER_GROUP));
  const pages = await Promise.all(groups.map((g) => fetchPerpTickers(g)));
  return { tickers: pages.flat(), fetchedAt: Date.now() };
}

/**
 * Solana perp tickers, refreshed every 30 seconds (CoinGecko updates /derivatives
 * every 30 seconds). The four venues list ~310 perps (11 Dec 2026: Phoenix 116,
 * Backpack 89, Pacifica 80, BULK 35), so a refresh reads two 250-ticker pages:
 * 2 calls per 30 s, at most 4 a minute per server instance.
 */
export async function getSolanaPerpTickers(): Promise<{ tickers: PerpTicker[]; fetchedAt: number }> {
  "use cache";
  // Expires inside freshnessOf's 5-minute stale window, like MARKET_CACHE (market-data.ts).
  cacheLife({ stale: 30, revalidate: 30, expire: 240 });
  return { tickers: await fetchSolanaPerpTickers(), fetchedAt: Date.now() };
}

const exchangeSchema = z.object({ id: z.string(), name: z.string(), image: z.string().nullable() });

/** Logo URL per derivatives exchange id, for FundFlow's venues (/derivatives/exchanges, every page). */
export async function getExchangeLogos(): Promise<Record<string, string>> {
  "use cache";
  cacheLife("days");
  const logos: Record<string, string> = {};
  for (let page = 1; page <= MAX_PAGES; page++) {
    const rows = await get("/derivatives/exchanges", { per_page: String(PAGE_SIZE), page: String(page) }, z.array(exchangeSchema));
    for (const r of rows) if (r.image && VENUE_IDS.some((id) => id === r.id)) logos[r.id] = r.image;
    if (rows.length < PAGE_SIZE) break;
  }
  return logos;
}

// ---------------------------------------------------------------------------
// Coins and real-world assets

const coinMarketSchema = z.object({ id: z.string(), symbol: z.string(), name: z.string(), image: z.string() });

export type AssetInfo = { symbol: string; name: string; image: string };

/** Symbol, name and logo per coin id. */
export async function getCoins(ids: readonly string[]): Promise<Record<string, AssetInfo>> {
  "use cache";
  cacheLife("hours");
  if (ids.length === 0) return {};
  const rows = await get(
    "/coins/markets",
    { vs_currency: "usd", ids: [...ids].sort().join(","), per_page: String(PAGE_SIZE) },
    z.array(coinMarketSchema)
  );
  return Object.fromEntries(
    rows.map((r) => [r.id, { symbol: r.symbol.toUpperCase(), name: r.name, image: r.image }])
  );
}

/** The largest coins (by market cap) in a CoinGecko category: id and symbol. */
export async function getCategoryCoins(categoryId: string): Promise<{ id: string; symbol: string }[]> {
  "use cache";
  cacheLife("days");
  return get(
    "/coins/markets",
    { vs_currency: "usd", category: categoryId, order: "market_cap_desc", per_page: String(PAGE_SIZE) },
    z.array(z.object({ id: z.string(), symbol: z.string() }))
  );
}

const rwaSchema = z.object({
  id: z.string(),
  symbol: z.string(),
  name: z.string(),
  asset_type: z.string(),
  image: z.string().nullable(),
});

export type RwaInfo = AssetInfo & { assetType: string };

/** Symbol, name, logo and asset type (stock, etf, commodity) per RWA id. */
export async function getRwas(ids: readonly string[]): Promise<Record<string, RwaInfo>> {
  "use cache";
  cacheLife("days");
  if (ids.length === 0) return {};
  const rows = await get(
    "/rwas/markets",
    { ids: [...ids].sort().join(","), include_non_tokenized: "true", per_page: String(PAGE_SIZE) },
    z.array(rwaSchema)
  );
  return Object.fromEntries(
    rows
      .filter((r) => r.image)
      .map((r) => [
        r.id,
        { symbol: r.symbol.toUpperCase(), name: r.name, image: r.image as string, assetType: r.asset_type },
      ])
  );
}

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

const coinListSchema = z.array(
  z.object({ id: z.string(), platforms: z.record(z.string(), z.string().nullable()).optional() })
);

/** Solana token mint (what Jupiter swaps) per coin id, for every coin that has one. */
export async function getSolanaMints(): Promise<Record<string, string>> {
  "use cache";
  cacheLife("days");
  const coins = await get("/coins/list", { include_platform: "true" }, coinListSchema);
  const mints: Record<string, string> = {};
  for (const c of coins) {
    const mint = c.platforms?.solana;
    if (mint) mints[c.id] = mint;
  }
  // SOL itself is native; Jupiter trades it as wrapped SOL.
  mints.solana = WRAPPED_SOL_MINT;
  return mints;
}

/** Logo URL for a coin id, or null when CoinGecko isn't configured. Throws when the request fails. */
export async function getCoinImageUrl(coinId: string): Promise<string | null> {
  if (!client()) return null;
  const coins = await getCoins([coinId]);
  return coins[coinId]?.image ?? null;
}

// ---------------------------------------------------------------------------
// Hedge checks (src/lib/hedge-checks.ts), each refreshed every 10 minutes

const poolsSchema = z.object({ data: z.array(z.object({ attributes: z.object({ reserve_in_usd: z.string().nullable() }) })) });

/** Sum of reserve_in_usd across a Solana token's top pools (/onchain/networks/solana/tokens/{mint}/pools, first page). */
export async function getExitLiquidityUsd(mint: string): Promise<number> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  const { data } = await get(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools`, {}, poolsSchema);
  return data.reduce((sum, p) => sum + (Number(p.attributes.reserve_in_usd) || 0), 0);
}

/** USD price per coin id for the entry-basis and peg checks (missing ids left out). */
export async function getCheckPrices(ids: readonly string[]): Promise<Record<string, number>> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  if (ids.length === 0) return {};
  const rows = await get("/simple/price", { ids: [...ids].sort().join(","), vs_currencies: "usd" }, simplePriceSchema);
  return Object.fromEntries(Object.entries(rows).flatMap(([id, p]) => (p.usd === undefined ? [] : [[id, p.usd]])));
}

const rwaPriceSchema = z.array(
  z.object({ id: z.string(), tokenized_market_data: z.object({ current_price: z.number().nullable() }).nullable().optional() })
);

/**
 * CoinGecko's price per RWA id: its tokenized market (every tokenised version
 * together); CoinGecko reports no exchange price for the stock itself.
 */
export async function getRwaPrices(ids: readonly string[]): Promise<Record<string, number>> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  if (ids.length === 0) return {};
  const rows = await get("/rwas/markets", { ids: [...ids].sort().join(","), per_page: String(PAGE_SIZE) }, rwaPriceSchema);
  return Object.fromEntries(rows.flatMap((r) => (r.tokenized_market_data?.current_price ? [[r.id, r.tokenized_market_data.current_price]] : [])));
}

const chartSchema = z.object({ prices: z.array(z.tuple([z.number(), z.number()])) });

/** Daily USD prices of a coin over the last `days` (/coins/{id}/market_chart), oldest first: [unix ms, price]. */
export async function getPriceHistory(coinId: string, days: number): Promise<[number, number][]> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  const { prices } = await get(
    `/coins/${encodeURIComponent(coinId)}/market_chart`,
    { vs_currency: "usd", days: String(days), interval: "daily" },
    chartSchema
  );
  return prices;
}

// ---------------------------------------------------------------------------
// Prices

const simplePriceSchema = z.record(z.string(), z.object({ usd: z.number().optional() }));

/** USD price per coin id (missing ids left out), refreshed every 2 minutes. */
export async function getUsdPrices(ids: readonly string[]): Promise<Record<string, number>> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 });
  const rows = await get("/simple/price", { ids: [...ids].sort().join(","), vs_currencies: "usd" }, simplePriceSchema);
  return Object.fromEntries(Object.entries(rows).flatMap(([id, p]) => (p.usd === undefined ? [] : [[id, p.usd]])));
}

// ---------------------------------------------------------------------------
// Wallets

const numberOrNull = z
  .union([z.string(), z.number()])
  .nullable()
  .optional()
  .transform((v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v)));

const walletBalancesSchema = z.object({
  data: z.object({
    attributes: z.object({
      balances: z.array(
        z.object({
          address: z.string(),
          token_type: z.string().nullable().optional(),
          // Null for tokens CoinGecko knows nothing about.
          symbol: z.string().nullable(),
          name: z.string().nullable(),
          decimals: z.number(),
          coingecko_coin_id: z.string().nullable().optional(),
          balance: z.string(),
          balance_raw: z.string(),
          price_usd: numberOrNull,
          value_usd: numberOrNull,
          total_reserve_in_usd: numberOrNull,
        })
      ),
    }),
  }),
});

/** One token a wallet holds, as CoinGecko reports it. */
export type WalletBalance = {
  /** SPL mint; "11111111111111111111111111111111" for native SOL. */
  mint: string;
  native: boolean;
  symbol: string;
  name: string;
  decimals: number;
  coinId: string | null;
  amount: number;
  /** The balance in the token's smallest units. */
  units: string;
  priceUsd: number | null;
  valueUsd: number | null;
  /** Reserves across the token's Solana pools: how much could be sold out of. */
  reserveUsd: number | null;
};

/**
 * A Solana wallet's tokens (/onchain/wallets/{address}/balances), refreshed
 * every 2 minutes per address. Null when the API key or plan doesn't cover
 * wallet data; throws on any other failure.
 */
export async function getWalletBalances(address: string): Promise<WalletBalance[] | null> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 120, expire: 120 });
  const api = client();
  if (!api) return null;
  const url = `${api.baseUrl}/onchain/wallets/${encodeURIComponent(address)}/balances?${new URLSearchParams({ networks: "solana" })}`;
  const res = await fetch(url, { headers: api.headers, signal: AbortSignal.timeout(10_000) });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new CoinGeckoUnavailableError(`CoinGecko wallet balances returned ${res.status}`);
  const { data } = walletBalancesSchema.parse(await res.json());
  return data.attributes.balances.map((b) => ({
    mint: b.address,
    native: b.token_type === "native",
    symbol: b.symbol ?? `${b.address.slice(0, 4)}…`,
    name: b.name ?? b.address,
    decimals: b.decimals,
    coinId: b.coingecko_coin_id ?? null,
    amount: Number(b.balance),
    units: b.balance_raw,
    priceUsd: b.price_usd,
    valueUsd: b.value_usd,
    reserveUsd: b.total_reserve_in_usd,
  }));
}
