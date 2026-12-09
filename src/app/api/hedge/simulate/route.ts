import { z } from "zod";

import { simulateTransaction } from "@/lib/hedge-deps";
import { explainSimulation, inspectTransaction, type SimulationVerdict } from "@/lib/hedge-tx";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";

// POST /api/hedge/simulate { transaction, legs } → the last check before the
// wallet opens: the exact unsigned transaction, simulated with sigVerify off
// and its own blockhash, explained in plain words. `legs` (from the build)
// only names the failing leg. Failures are logged by simulateTransaction.

const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge-simulate");
const bodySchema = z.object({
  transaction: z.string().min(1).max(2_000),
  legs: z.array(z.enum(["compute", "spot", "short"])).max(64),
});

const json = (body: SimulationVerdict | { error: string }, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds), "cache-control": "no-store" } }
    );
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Expected { transaction, legs }" }, 400);
  const { transaction, legs } = parsed.data;
  let inspected;
  try {
    inspected = inspectTransaction(transaction);
  } catch {
    return json({ error: "Not a Solana transaction" }, 400);
  }
  if (legs.length !== inspected.instructions) return json({ error: "One leg per instruction" }, 400);
  if (inspected.signers !== 1) {
    return json({ ok: false, expired: false, message: "This transaction needs a signature besides your wallet's, so FundFlow won't send it." });
  }
  try {
    return json(explainSimulation(await simulateTransaction(transaction, { replaceRecentBlockhash: false }), legs));
  } catch (error) {
    console.error("Pre-sign simulation unavailable:", error instanceof Error ? error.message : error);
    return json({ error: "Solana RPC isn't answering" }, 502);
  }
}
