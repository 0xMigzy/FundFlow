import { z } from "zod";

import { buildCloseSpot } from "@/lib/hedge-close";
import { excludeDexesSchema, hedgeStepRoute, walletSchema } from "@/lib/hedge-deps";

// POST /api/hedge/close/spot { wallet, symbol, excludeDexes? } → step 2 of
// closing (or selling back a buy that never got its short): the unsigned
// Jupiter swap of the coin → USDC, for what the records hold capped at the
// wallet's balance now (native SOL keeps the fees and the wallet's minimum).
// excludeDexes: Jupiter DEX labels the route must avoid. A build's `quotedAt`
// is when its Jupiter route was fetched. Each build logs one `hedge.build`
// line. Nothing is signed or sent here.

export const POST = hedgeStepRoute({
  step: "closeSpot",
  body: z.object({ wallet: walletSchema, symbol: z.string().min(1).max(32), excludeDexes: excludeDexesSchema.default([]) }),
  usage: "{ wallet, symbol, excludeDexes? }",
  build: ({ wallet, symbol, excludeDexes }, deps) => buildCloseSpot({ wallet, symbol: symbol.toUpperCase(), excludeDexes }, deps),
});
