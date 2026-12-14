import { z } from "zod";

import { buildWithdraw } from "@/lib/hedge-close";
import { hedgeStepRoute, walletSchema } from "@/lib/hedge-deps";

// POST /api/hedge/withdraw { wallet } → the unsigned fee-free Phoenix (one transaction)
// withdrawal of the wallet's idle USDC: Phoenix's withdrawable collateral less
// the margin its open hedges reserve. Each build logs one `hedge.build` line.
// Nothing is signed or sent here.

export const POST = hedgeStepRoute({
  step: "withdraw",
  body: z.object({ wallet: walletSchema }),
  usage: "{ wallet }",
  build: (body, deps) => buildWithdraw(body, deps),
});
