import { getDb } from "@/lib/db";
import {
  clientKey,
  createMemoryRateLimiter,
  createTursoRateLimiter,
  RPC_RATE_LIMIT,
  type RateLimiter,
  type RateLimitResult,
} from "@/lib/rate-limit";
import { MAX_RPC_BODY_BYTES, parseRpcRequest, rpcError } from "@/lib/rpc-proxy";

// The wallet connection's endpoint. Forwards allow-listed JSON-RPC calls to
// SOLANA_RPC_URL, which never leaves the server (not in responses, not in logs).

const INTERNAL_ERROR = -32603;
const RATE_LIMITED = -32005;

// Per instance: Turso when configured (shared across instances), memory otherwise
// and as the fallback when Turso can't be reached.
const memoryLimiter = createMemoryRateLimiter(RPC_RATE_LIMIT);
let tursoLimiter: RateLimiter | null | undefined;

async function rateLimit(key: string, cost: number): Promise<RateLimitResult> {
  if (tursoLimiter === undefined) {
    const db = getDb();
    tursoLimiter = db ? createTursoRateLimiter(db, RPC_RATE_LIMIT) : null;
  }
  if (tursoLimiter) {
    try {
      return await tursoLimiter.hit(key, Date.now(), cost);
    } catch (error) {
      console.error("RPC proxy: rate limit store unavailable, using memory:", error);
    }
  }
  return memoryLimiter.hit(key, Date.now(), cost);
}

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

export async function POST(request: Request) {
  const upstream = process.env.SOLANA_RPC_URL;
  if (!upstream) return json(rpcError(null, INTERNAL_ERROR, "RPC is not configured"), 503);

  if (Number(request.headers.get("content-length") ?? 0) > MAX_RPC_BODY_BYTES) {
    return json(rpcError(null, INTERNAL_ERROR, "Request too large"), 413);
  }
  const parsed = parseRpcRequest(await request.text());
  if (!parsed.ok) return json(parsed.body, parsed.status);

  const limit = await rateLimit(clientKey(request.headers), parsed.calls);
  if (!limit.allowed) {
    const id = Array.isArray(parsed.payload) ? null : parsed.payload.id;
    return json(rpcError(id, RATE_LIMITED, "Too many requests"), 429, {
      "retry-after": String(limit.retryAfterSeconds),
    });
  }

  let res: Response;
  try {
    res = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(parsed.payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    console.error("RPC proxy: upstream request failed:", error instanceof Error ? error.name : "unknown");
    return json(rpcError(null, INTERNAL_ERROR, "Solana RPC unavailable"), 502);
  }
  if (res.status === 429) {
    // The provider's own limit: answer 429 so web3.js backs off and retries.
    const retryAfter = res.headers.get("retry-after");
    return json(
      rpcError(null, RATE_LIMITED, "Solana RPC is busy, try again shortly"),
      429,
      retryAfter ? { "retry-after": retryAfter } : {}
    );
  }
  if (!res.ok) {
    console.error(`RPC proxy: upstream returned ${res.status}`);
    return json(rpcError(null, INTERNAL_ERROR, "Solana RPC unavailable"), 502);
  }
  return new Response(res.body, {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
