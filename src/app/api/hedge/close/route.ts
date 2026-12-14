import { z } from "zod";

import { buildClose } from "@/lib/hedge-close";
import { excludeDexesSchema, hedgeStepRoute, walletSchema } from "@/lib/hedge-deps";

// POST /api/hedge/close { wallet, symbol, excludeDexes? } → the unsigned
// one-transaction close of the wallet's hedges on that market: a reduce-only
// Phoenix buy-back (capped at the Phoenix position, filling completely within
// 1% of the mark), the fee-free withdrawal of their margin and result, and the
// Jupiter sale of their coin (what the records hold, capped at the wallet's
// balance now). A coin an earlier two-signature hedge left without its short
// is closed with the sale alone. excludeDexes: Jupiter DEX labels the route
// must avoid. A build's `quotedAt` is when its Jupiter route was fetched.
// Each build logs one `hedge.build` line. Nothing is signed or sent here.

export const POST = hedgeStepRoute({
  step: "close",
  body: z.object({ wallet: walletSchema, symbol: z.string().min(1).max(32), excludeDexes: excludeDexesSchema.default([]) }),
  usage: "{ wallet, symbol, excludeDexes? }",
  build: ({ wallet, symbol, excludeDexes }, deps) => buildClose({ wallet, symbol: symbol.toUpperCase(), excludeDexes }, deps),
});
