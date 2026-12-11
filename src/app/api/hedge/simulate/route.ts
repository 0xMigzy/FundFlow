import { z } from "zod";

import { fundingRecheck, leverageRecheck, rowEconomics, type FundingChanged, type LeverageChanged } from "@/lib/hedge";
import { simulateTransaction } from "@/lib/hedge-deps";
import { explainSimulation, inspectTransaction, type SimulationVerdict } from "@/lib/hedge-tx";
import { getSpotRows } from "@/lib/market-data";
import { MAX_HEDGE_LEVERAGE } from "@/lib/math";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import { phoenixMarket } from "@/lib/phoenix-sdk";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { fetchPhoenixFunding, liveRateKey } from "@/lib/solana-funding";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

// POST /api/hedge/simulate { transaction, legs, hedge? } → the last check
// before the wallet opens: the exact unsigned transaction, simulated with
// sigVerify off and its own blockhash, explained in plain words. `legs` (from
// the build) only names the failing leg. `hedge` (the quote's symbol, size,
// margin and leverage) re-reads Phoenix's leverage limit first and refuses
// with kind "leverageChanged" when it dropped below the quote's leverage, and
// re-reads Phoenix's funding and refuses with kind "fundingChanged" when it no
// longer pays shorts or no longer beats the fees over the hedge type's hold.
// Failures are logged by simulateTransaction.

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
});

const json = (body: SimulationVerdict | LeverageChanged | FundingChanged | { error: string }, status = 200) =>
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

/** Phoenix's funding for the quoted hedge, read again, against the listed row's fees and hold; null while it still pays. */
async function fundingChanged(hedge: Hedge): Promise<FundingChanged | null> {
  const standard = hedge.margin.toLowerCase() === "usdc";
  const [rates, { rows, efficientRows }] = await Promise.all([fetchPhoenixFunding(), getSpotRows()]);
  const hourlyRate = rates[liveRateKey(hedge.symbol)];
  if (hourlyRate === undefined) throw new Error(`Phoenix reports no funding for ${hedge.symbol}`);
  const row = standard
    ? rows.find((r) => r.symbol === hedge.symbol)
    : efficientRows.find((r) => r.symbol === hedge.symbol && r.margin === hedge.margin);
  return fundingRecheck({ symbol: hedge.symbol, hourlyRate, economics: row ? rowEconomics(row) : null });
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
  if (!parsed.success) return json({ error: "Expected { transaction, legs, hedge? }" }, 400);
  const { transaction, legs, hedge } = parsed.data;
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
  if (hedge) {
    try {
      const [leverage, funding] = await Promise.all([leverageChanged(hedge), fundingChanged(hedge)]);
      const changed = leverage ?? funding;
      if (changed) return json(changed);
    } catch (error) {
      console.error("Leverage or funding re-check unavailable:", error instanceof Error ? error.message : error);
      return json({ error: "Phoenix isn't answering" }, 502);
    }
  }
  try {
    return json(explainSimulation(await simulateTransaction(transaction, { replaceRecentBlockhash: false }), legs));
  } catch (error) {
    console.error("Pre-sign simulation unavailable:", error instanceof Error ? error.message : error);
    return json({ error: "Solana RPC isn't answering" }, 502);
  }
}
