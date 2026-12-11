import { isAddress } from "@solana/kit";
import { z } from "zod";

import { getDb } from "@/lib/db";
import { isMarginBuildable } from "@/lib/efficient-hedge-config";
import { buildEfficientHedge } from "@/lib/efficient-hedge";
import { buildHedge, rowEconomics, type HedgeBuild } from "@/lib/hedge";
import { serverEfficientHedgeDeps, serverHedgeDeps } from "@/lib/hedge-deps";
import { loadHedges, migrateHedges } from "@/lib/hedge-records";
import { getMarketData, getSpotRows } from "@/lib/market-data";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { PlainError } from "@/lib/solana-rpc";
import { DEFAULT_LEVERAGE } from "@/lib/venues";
import { MAX_HEDGE_LEVERAGE } from "@/lib/math";

// POST /api/hedge { wallet, symbol, amountUsd, margin?, leverage? } → the
// unsigned one-click hedge after every check, or the plain reason it can't be
// signed. margin "usdc" (the default): Jupiter spot buy + Phoenix USDC deposit
// of the size ÷ leverage and short. A margin token's symbol ("JitoSOL"): the
// efficient hedge, whose spot is Phoenix margin (src/lib/efficient-hedge.ts),
// only while it's buildable (NEXT_PUBLIC_EFFICIENT_HEDGE and
// EFFICIENT_MARGIN_TOKENS). leverage (default 1) up to 5× and Phoenix's tier
// for the size; an efficient hedge up to its token's 1 ÷ (1 − discount).
// Before building, Phoenix's funding and the token's exit liquidity are read
// again: kind "fundingChanged" when funding no longer pays or no longer beats
// the fees over the hedge type's hold (Standard 7 days, Efficient 30), kind
// "exitLiquidity" when the size is too large for it to sell back (the full
// list is at the top of src/lib/hedge.ts). Nothing is signed or sent here.

const MAX_AMOUNT_USD = 10_000_000;
const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge");

const bodySchema = z.object({
  wallet: z.string().refine(isAddress),
  symbol: z.string().min(1).max(32),
  amountUsd: z.number().positive().max(MAX_AMOUNT_USD),
  margin: z.string().min(1).max(16).default("usdc"),
  leverage: z.number().min(1).max(MAX_HEDGE_LEVERAGE).default(DEFAULT_LEVERAGE),
});

const json = (body: HedgeBuild | { error: string }, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const unavailable = (message: string) => json({ ok: false, kind: "unavailable", message });

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds), "cache-control": "no-store" } }
    );
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !isAddress(parsed.data.wallet)) return json({ error: "Expected { wallet, symbol, amountUsd, margin?, leverage? }" }, 400);
  const { wallet, symbol, amountUsd, margin, leverage } = parsed.data;
  const standard = margin.toLowerCase() === "usdc";
  if (!standard && !isMarginBuildable(margin)) return unavailable(`FundFlow doesn't hedge with ${margin} as margin yet.`);

  try {
    // Only hedges Earn lists: a standard row whose spot token passed the Jupiter checks, or an efficient row for this margin token.
    const [{ rows, efficientRows }, { spotMints }] = await Promise.all([getSpotRows(), getMarketData()]);
    const row = standard ? rows.find((r) => r.symbol === symbol) : efficientRows.find((r) => r.symbol === symbol && r.margin === margin);
    const mint = row && standard ? spotMints[row.asset.key] : row?.marginOption?.mint;
    if (!row || !mint || (!standard && !row.marginOption?.buildable)) return unavailable("This hedge isn't available right now.");

    // One kind of hedge per market, so closing knows what it unwinds.
    const kind = standard ? "usdc" : margin;
    const db = getDb();
    if (db) {
      await migrateHedges(db);
      const other = (await loadHedges(db, wallet)).open.find((h) => h.symbol === symbol.toUpperCase() && h.margin !== kind);
      if (other) {
        return unavailable(`Close your ${symbol} hedge with ${other.margin === "usdc" ? "USDC" : other.margin} as margin first: a market holds one kind of hedge at a time.`);
      }
    }
    const economics = rowEconomics(row);
    return json(
      standard
        ? await buildHedge({ wallet, symbol, mint, amountUsd, leverage, economics }, serverHedgeDeps())
        : await buildEfficientHedge({ wallet, symbol, amountUsd, margin, leverage, economics }, serverEfficientHedgeDeps())
    );
  } catch (error) {
    if (error instanceof PlainError) return unavailable(error.message);
    console.error("Hedge build failed:", error instanceof Error ? error.message : error);
    return json({ ok: false, kind: "unavailable", message: "Couldn't build the hedge right now. Try again in a moment." }, 502);
  }
}
