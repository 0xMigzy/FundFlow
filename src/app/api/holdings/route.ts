import { isAddress } from "@solana/kit";
import { z } from "zod";

import { getCategoryCoins, getCoins, getWalletBalances } from "@/lib/coingecko";
import { EFFICIENT_HEDGE_ENABLED } from "@/lib/efficient-hedge-config";
import { holdingsWithHedges, type HoldingsView, type UiScale } from "@/lib/holdings";
import { getSpotRows } from "@/lib/market-data";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import { LOOKUP_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { rpcCall } from "@/lib/solana-rpc";
import { HOLD_DAYS } from "@/lib/venues";

// POST /api/holdings { wallet } → the wallet's tokens (CoinGecko) with the
// hedge Phoenix offers on each (src/lib/holdings.ts). 503 { plan: true } when
// the CoinGecko key or plan doesn't cover wallet data: Discover hides the section.

const rateLimit = routeRateLimiter(LOOKUP_RATE_LIMIT, "holdings");
const bodySchema = z.object({ wallet: z.string().refine(isAddress) });

const json = (body: HoldingsView | { error: string; plan?: true }, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const mintsSchema = z.object({
  value: z.array(
    z
      .object({
        data: z.object({
          parsed: z.object({
            info: z.object({
              extensions: z.array(z.object({ extension: z.string(), state: z.record(z.string(), z.unknown()).optional() })).optional(),
            }),
          }),
        }),
      })
      .nullable()
  ),
});
const scaleSchema = z.object({
  multiplier: z.coerce.number(),
  newMultiplier: z.coerce.number(),
  newMultiplierEffectiveTimestamp: z.coerce.number(),
});

/** Each Token-2022 mint's scaled UI amount config (xStocks), from the chain. */
async function loadScales(mints: readonly string[]): Promise<Record<string, UiScale>> {
  if (mints.length === 0) return {};
  const { value } = await rpcCall("getMultipleAccounts", [mints, { encoding: "jsonParsed" }], mintsSchema);
  const scales: Record<string, UiScale> = {};
  value.forEach((account, i) => {
    const ext = account?.data.parsed.info.extensions?.find((e) => e.extension === "scaledUiAmountConfig");
    const state = scaleSchema.safeParse(ext?.state);
    if (state.success) {
      const { multiplier, newMultiplier, newMultiplierEffectiveTimestamp } = state.data;
      scales[mints[i]] = { multiplier, newMultiplier, newMultiplierEffectiveAt: newMultiplierEffectiveTimestamp };
    }
  });
  return scales;
}

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds), "cache-control": "no-store" } }
    );
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Expected { wallet }" }, 400);
  const { wallet } = parsed.data;

  try {
    const balances = await getWalletBalances(wallet);
    if (!balances) return json({ error: "Wallet data isn't available on this CoinGecko plan", plan: true }, 503);
    const coinIds = [...new Set(balances.flatMap((b) => (b.coinId ? [b.coinId] : [])))];
    const [registry, { rows }, xstocks, images] = await Promise.all([
      fetchCollateralAssets(),
      getSpotRows(),
      getCategoryCoins("xstocks-ecosystem"),
      getCoins(coinIds).then(
        (coins) => Object.fromEntries(Object.entries(coins).map(([id, c]) => [id, c.image])),
        (error: unknown) => {
          console.error("Holding logos unavailable:", error instanceof Error ? error.message : error);
          return {} as Record<string, string>;
        }
      ),
    ]);
    const xstockIds = new Set(xstocks.map((x) => x.id));
    const scales = await loadScales(balances.filter((b) => b.coinId !== null && xstockIds.has(b.coinId)).map((b) => b.mint));
    const holdings = holdingsWithHedges({
      balances,
      registry,
      rows,
      xstocks,
      images,
      holdDays: HOLD_DAYS,
      xstockBuildable: EFFICIENT_HEDGE_ENABLED,
      scales,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    const keys = new Set(holdings.flatMap((h) => (h.hedge ? [h.hedge.rowKey] : [])));
    return json({ holdings, rows: Object.fromEntries(rows.filter((r) => keys.has(r.key)).map((r) => [r.key, r])) });
  } catch (error) {
    console.error("Holdings unavailable:", error instanceof Error ? error.message : error);
    return json({ error: "CoinGecko or Phoenix isn't answering right now." }, 502);
  }
}
