import { z } from "zod";

import { fundingRecheck, leverageRecheck, type FundingChanged, type LeverageChanged } from "@/lib/hedge";
import { isBlockhashValid, jupiterDexLabel, simulateTransaction, simulationCode } from "@/lib/hedge-deps";
import {
  explainSimulation,
  inspectTransaction,
  sizeProblem,
  type InspectedTransaction,
  type SimulationReason,
  type SimulationResult,
  type SimulationVerdict,
} from "@/lib/hedge-tx";
import { MAX_HEDGE_LEVERAGE } from "@/lib/math";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import { phoenixMarket } from "@/lib/phoenix-sdk";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { fetchPhoenixFunding, liveRateKey } from "@/lib/solana-funding";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

// POST /api/hedge/simulate { transaction, legs, hedge?, flow?, quotedAt? } →
// the last check before the wallet opens. The transaction must need only the
// wallet's signature and fit Solana's size limits. `hedge` (the quote's symbol,
// size, margin and leverage) re-reads Phoenix's leverage limit first and
// refuses with kind "leverageChanged" when it dropped below the quote's
// leverage, and re-reads Phoenix's funding and refuses with kind
// "fundingChanged" when it no longer pays shorts. Then the transaction's own
// blockhash must still be valid (reason "expired" otherwise), and the exact
// transaction is simulated (sigVerify off, the latest blockhash in place of
// its own) and explained in plain words with a `reason`, and `excludeDex`
// when a pool inside the swap failed. `legs` (from the build) only names the
// failing leg; `flow` marks a close (and is logged) and `quotedAt` (the
// build's) gives the quote's age in the `hedge.check` log line.
// Simulation failures are also logged by simulateTransaction.

const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge-simulate");
const bodySchema = z.object({
  transaction: z.string().min(1).max(2_000),
  legs: z.array(z.enum(["compute", "spot", "short"])).max(64),
  hedge: z
    .object({
      symbol: z.string().min(1).max(32),
      amountUsd: z.number().positive(),
      margin: z.string().min(1).max(16).default("usdc"),
      leverage: z.number().min(1).max(MAX_HEDGE_LEVERAGE).default(DEFAULT_LEVERAGE),
    })
    .optional(),
  flow: z.enum(["standard-open", "efficient-open", "standard-close", "efficient-close"]).optional(),
  quotedAt: z.number().int().positive().optional(),
});

/** A refusal from the check itself: the simulation's verdict without the failing program, plus its DEX's label. */
type CheckFailure = { ok: false; expired: boolean; message: string; reason: SimulationReason; excludeDex?: string };

const json = (body: Extract<SimulationVerdict, { ok: true }> | CheckFailure | LeverageChanged | FundingChanged | { error: string }, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

type Hedge = NonNullable<z.infer<typeof bodySchema>["hedge"]>;

/** Phoenix's live limit for the quoted hedge, read again; null while the quote's leverage still holds. */
async function leverageChanged(hedge: Hedge): Promise<LeverageChanged | null> {
  const standard = hedge.margin.toLowerCase() === "usdc";
  const [market, assets] = await Promise.all([phoenixMarket(hedge.symbol, { fresh: true }), standard ? null : fetchCollateralAssets()]);
  const asset = assets?.find((a) => a.symbol === hedge.margin);
  // A token Phoenix no longer lists fails the simulation itself.
  if (!standard && !asset) return null;
  return leverageRecheck({
    symbol: hedge.symbol,
    amountUsd: hedge.amountUsd,
    leverage: hedge.leverage,
    market,
    margin: asset ? { discountBps: asset.discountBps, exchangeRate: 1 } : "usdc",
  });
}

/** Phoenix's funding for the quoted hedge, read again; null while it still pays shorts. */
async function fundingChanged(hedge: Hedge): Promise<FundingChanged | null> {
  const hourlyRate = (await fetchPhoenixFunding())[liveRateKey(hedge.symbol)];
  if (hourlyRate === undefined) throw new Error(`Phoenix reports no funding for ${hedge.symbol}`);
  return fundingRecheck({ symbol: hedge.symbol, hourlyRate });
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
  if (!parsed.success) return json({ error: "Expected { transaction, legs, hedge?, flow?, quotedAt? }" }, 400);
  const { transaction, legs, hedge, flow, quotedAt } = parsed.data;
  let inspected: InspectedTransaction;
  try {
    inspected = inspectTransaction(transaction);
  } catch {
    return json({ error: "Not a Solana transaction" }, 400);
  }
  if (legs.length !== inspected.instructions) return json({ error: "One leg per instruction" }, 400);
  // One hedge.check line per check: no wallet, amount or key in it.
  const log = (fields: Record<string, unknown>) =>
    console.info(
      JSON.stringify({
        event: "hedge.check",
        flow: flow ?? null,
        bytes: inspected.bytes,
        accounts: inspected.accounts,
        quoteAgeMs: quotedAt === undefined ? null : Date.now() - quotedAt,
        ...fields,
      })
    );
  if (inspected.signers !== 1) {
    log({ refused: "signers" });
    return json({ ok: false, expired: false, reason: "other", message: "This transaction needs a signature besides your wallet's, so FundFlow won't send it." });
  }
  const tooLarge = sizeProblem(inspected);
  if (tooLarge) {
    log({ refused: "size" });
    return json({ ok: false, expired: false, reason: "other", message: tooLarge });
  }
  if (hedge) {
    try {
      const [leverage, funding] = await Promise.all([leverageChanged(hedge), fundingChanged(hedge)]);
      const changed = leverage ?? funding;
      if (changed) {
        log({ refused: changed.kind });
        return json(changed);
      }
    } catch (error) {
      console.error("Leverage or funding re-check unavailable:", error instanceof Error ? error.message : error);
      return json({ error: "Phoenix isn't answering" }, 502);
    }
  }
  let blockhashValid: boolean;
  let simulation: SimulationResult;
  try {
    [blockhashValid, simulation] = await Promise.all([isBlockhashValid(inspected.blockhash), simulateTransaction(transaction)]);
  } catch (error) {
    console.error("Pre-sign simulation unavailable:", error instanceof Error ? error.message : error);
    return json({ error: "Solana RPC isn't answering" }, 502);
  }
  if (!blockhashValid) {
    log({ blockhashValid, simulation: simulationCode(simulation.err), reason: "expired" });
    return json({ ok: false, expired: true, reason: "expired", message: "The quote expired." });
  }
  const verdict = explainSimulation(simulation, legs, { closing: flow?.endsWith("-close") });
  if (verdict.ok) {
    log({ blockhashValid, simulation: "ok" });
    return json(verdict);
  }
  const excludeDex = verdict.failedProgram ? await jupiterDexLabel(verdict.failedProgram) : null;
  log({ blockhashValid, simulation: simulationCode(simulation.err), reason: verdict.reason, excludeDex });
  return json({ ok: false, expired: verdict.expired, message: verdict.message, reason: verdict.reason, ...(excludeDex ? { excludeDex } : {}) });
}
