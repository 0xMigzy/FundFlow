import { z } from "zod";

import { buildCloseShort } from "@/lib/hedge-close";
import { hedgeStepRoute, walletSchema } from "@/lib/hedge-deps";

// POST /api/hedge/close/short { wallet, symbol } → step 1 of closing: the
// unsigned Phoenix reduce-only buy-back of the wallet's open hedges on that
// market (capped at the Phoenix position), filling completely within 1% of
// the mark, and the fee-free withdrawal of their margin and result. A build's
// `quotedAt` is when Phoenix's mark was read. Each build logs one
// `hedge.build` line. Nothing is signed or sent here.

export const POST = hedgeStepRoute({
  step: "closeShort",
  body: z.object({ wallet: walletSchema, symbol: z.string().min(1).max(32) }),
  usage: "{ wallet, symbol }",
  build: ({ wallet, symbol }, deps) => buildCloseShort({ wallet, symbol: symbol.toUpperCase() }, deps),
});
