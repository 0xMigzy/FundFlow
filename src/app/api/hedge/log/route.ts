import { z } from "zod";

import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";

// POST /api/hedge/log { flow, step?, event, quoteAgeMs?, signature?, error?, bytes?, accounts?, staticAccounts?, lookupAccounts? }
// → 204. What happened to a hedge's transaction (open, close or withdraw) after the check before
// signing (the wallet opening, signing, sending, landing or failing), written
// as one `hedge.attempt` line in the server's console. No wallet address is
// accepted, and any address-like text in `error` is shortened to first4…last4.

const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, "hedge-log");

const bodySchema = z
  .object({
    flow: z.enum(["open", "close", "withdraw"]),
    step: z.enum(["open", "close", "withdraw"]).optional(),
    event: z.enum(["walletOpened", "signed", "sent", "landed", "reverted", "rejected", "signedTooLate", "sendFailed", "sendUncertain", "sendExpired"]),
    quoteAgeMs: z.number().int().nonnegative().max(86_400_000).optional(),
    // A transaction signature: 64 bytes in base58.
    signature: z
      .string()
      .regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/)
      .optional(),
    error: z.string().max(300).optional(),
    bytes: z.number().int().nonnegative().max(10_000).optional(),
    accounts: z.number().int().nonnegative().max(256).optional(),
    staticAccounts: z.number().int().nonnegative().max(256).optional(),
    lookupAccounts: z.number().int().nonnegative().max(256).optional(),
  })
  .strict();

/** Base58 runs the length of a Solana address (32–44 characters), as first4…last4. */
const shortenAddresses = (text: string) =>
  text.replace(/(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g, (a) => `${a.slice(0, 4)}…${a.slice(-4)}`);

export async function POST(request: Request) {
  const limit = await rateLimit(request.headers);
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds), "cache-control": "no-store" } }
    );
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: "Expected { flow, step?, event, quoteAgeMs?, signature?, error?, bytes?, accounts?, staticAccounts?, lookupAccounts? }" },
      { status: 400, headers: { "cache-control": "no-store" } }
    );
  }
  // `event` names the line; the client's event is `attempt`.
  const { event, error, ...rest } = parsed.data;
  console.info(JSON.stringify({ event: "hedge.attempt", attempt: event, ...rest, ...(error === undefined ? {} : { error: shortenAddresses(error) }) }));
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
