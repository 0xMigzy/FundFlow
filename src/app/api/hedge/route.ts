import { z } from "zod";

import { buildOpen } from "@/lib/hedge";
import { excludeDexesSchema, hedgeStepRoute, leverageSchema, walletSchema } from "@/lib/hedge-deps";
import { getMarketData, getSpotRows } from "@/lib/market-data";

// POST /api/hedge { wallet, symbol, amountUsd, leverage, excludeDexes? } → the
// unsigned one-transaction hedge (Jupiter swap USDC → the coin, Phoenix USDC
// deposit when idle margin doesn't cover it, and a market short that must
// fill completely), after every check in src/lib/hedge.ts: lookup table and
// Phoenix activation, leverage 1×–3× within Phoenix's tier for the size,
// funding still paying shorts, exit liquidity, the coins bought matching the
// short, USDC and SOL in the wallet, the size limit and a simulation. Or the
// plain reason it can't be signed. excludeDexes: Jupiter DEX labels the route
// must avoid (a failure's `excludeDex` from an earlier build or check). A
// build's `quotedAt` is when its Jupiter route was fetched. Each build logs
// one `hedge.build` line. Nothing is signed or sent here.

const MAX_AMOUNT_USD = 10_000_000;

export const POST = hedgeStepRoute({
  step: "open",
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
    return buildOpen({ wallet, symbol, mint, amountUsd, leverage, excludeDexes }, deps);
  },
});
