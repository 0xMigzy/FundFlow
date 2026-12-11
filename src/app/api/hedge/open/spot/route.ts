import { z } from "zod";

import { buildOpenSpot } from "@/lib/hedge";
import { excludeDexesSchema, hedgeStepRoute, leverageSchema, walletSchema } from "@/lib/hedge-deps";
import { getMarketData, getSpotRows } from "@/lib/market-data";

// POST /api/hedge/open/spot { wallet, symbol, amountUsd, leverage, excludeDexes? }
// → step 1 of opening: the unsigned Jupiter swap USDC → the coin, after every
// check for both steps (src/lib/hedge.ts: no unfinished hedge on the market,
// Phoenix activation, leverage 1×–3× within Phoenix's tier for the size,
// funding still paying shorts, exit liquidity, USDC for the swap and step 2's
// margin, SOL for both fees), or the plain reason it can't be signed.
// excludeDexes: Jupiter DEX labels the route must avoid (a failure's
// `excludeDex` from an earlier build or check). A build's `quotedAt` is when
// its Jupiter route was fetched. Each build logs one `hedge.build` line.
// Nothing is signed or sent here.

const MAX_AMOUNT_USD = 10_000_000;

export const POST = hedgeStepRoute({
  step: "openSpot",
  body: z.object({
    wallet: walletSchema,
    symbol: z.string().min(1).max(32),
    amountUsd: z.number().positive().max(MAX_AMOUNT_USD),
    leverage: leverageSchema,
    excludeDexes: excludeDexesSchema.default([]),
  }),
  usage: "{ wallet, symbol, amountUsd, leverage, excludeDexes? }",
  async build({ wallet, symbol, amountUsd, leverage, excludeDexes }, deps) {
    // Only hedges Earn lists: a row whose spot token passed the Jupiter checks.
    const [{ rows }, { spotMints }] = await Promise.all([getSpotRows(), getMarketData()]);
    const row = rows.find((r) => r.symbol === symbol);
    const mint = row ? spotMints[row.asset.key] : undefined;
    if (!mint) return { ok: false, kind: "unavailable", message: "This hedge isn't available right now." };
    return buildOpenSpot({ wallet, symbol, mint, amountUsd, leverage, excludeDexes }, deps);
  },
});
