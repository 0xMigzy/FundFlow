import { z } from "zod";

import { buildOpenShort } from "@/lib/hedge";
import { hedgeStepRoute, leverageSchema, walletSchema } from "@/lib/hedge-deps";

// POST /api/hedge/open/short { wallet, symbol, leverage } → step 2 of opening:
// the unsigned Phoenix USDC deposit (none when idle USDC on Phoenix covers the
// margin) and market short of what the wallet's oldest recorded buy without a
// short received, in the perp's lots, filling completely within 1% of the
// mark. Phoenix's leverage tiers and funding are read again first. A build's
// `quotedAt` is when Phoenix's mark was read. Each build logs one
// `hedge.build` line. Nothing is signed or sent here.

export const POST = hedgeStepRoute({
  step: "openShort",
  body: z.object({ wallet: walletSchema, symbol: z.string().min(1).max(32), leverage: leverageSchema }),
  usage: "{ wallet, symbol, leverage }",
  build: (body, deps) => buildOpenShort(body, deps),
});
