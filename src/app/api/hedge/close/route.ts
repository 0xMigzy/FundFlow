import { isAddress } from "@solana/kit";
import { z } from "zod";

import { getDb } from "@/lib/db";
import { buildHedgeClose, type HedgeCloseBuild } from "@/lib/hedge-close";
import { buildLog, excludeDexesSchema, serverCloseDeps } from "@/lib/hedge-deps";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { PlainError } from "@/lib/solana-rpc";

// POST /api/hedge/close { wallet, symbol, excludeDexes? } → the unsigned
// transaction that unwinds both legs of the wallet's one-click hedges on that
// market, after the same checks as opening, or the plain reason it can't be
// signed. excludeDexes: Jupiter DEX labels the spot route must avoid. A
// build's `quotedAt` is when its Jupiter route was fetched. Each build logs
// one `hedge.build` line.

const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge-close");
const bodySchema = z.object({
  wallet: z.string().refine(isAddress),
  symbol: z.string().min(1).max(32),
  excludeDexes: excludeDexesSchema.default([]),
});

const json = (body: HedgeCloseBuild | { error: string }, status = 200) =>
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
  if (!parsed.success || !isAddress(parsed.data.wallet)) return json({ error: "Expected { wallet, symbol, excludeDexes? }" }, 400);
  const db = getDb();
  if (!db) return json({ ok: false, kind: "unavailable", message: "FundFlow's records aren't configured." }, 503);
  const { wallet, excludeDexes } = parsed.data;
  const symbol = parsed.data.symbol.toUpperCase();
  // Which flow this close is shows in the hedges it unwinds (one kind per market).
  let flow = "close";
  const deps = serverCloseDeps(db);
  const openHedges = deps.openHedges;
  deps.openHedges = async (owner, market) => {
    const hedges = await openHedges(owner, market);
    if (hedges.length) flow = hedges[0].margin === "usdc" ? "standard-close" : "efficient-close";
    return hedges;
  };
  const log = buildLog();
  try {
    const result = await buildHedgeClose({ wallet, symbol, excludeDexes }, log.wrap(deps));
    log.write(flow, result);
    return json(result);
  } catch (error) {
    log.write(flow, { ok: false, kind: "unavailable" });
    if (error instanceof PlainError) return json({ ok: false, kind: "unavailable", message: error.message });
    console.error("Hedge close build failed:", error instanceof Error ? error.message : error);
    return json({ ok: false, kind: "unavailable", message: "Couldn't build the close right now. Try again in a moment." }, 502);
  }
}
