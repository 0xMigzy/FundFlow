// What /api/rpc lets the browser's wallet connection ask of our Solana RPC.
// Pure: parses and vets a JSON-RPC body; the route forwards what passes.

/** Reads for balances and history, plus sending and simulating signed transactions. */
export const RPC_ALLOWED_METHODS: ReadonlySet<string> = new Set([
  "getBalance",
  "getBlockHeight",
  "getTokenAccountsByOwner",
  "getLatestBlockhash",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getTransaction",
  "sendTransaction",
  "simulateTransaction",
]);

/** A signed transaction is at most 1,232 bytes (≈1.7 KB base64); this leaves room for batches. */
export const MAX_RPC_BODY_BYTES = 64 * 1024;
export const MAX_RPC_BATCH = 10;

type Id = string | number | null;
export type RpcCall = { jsonrpc: "2.0"; id: string | number; method: string; params?: unknown[] | Record<string, unknown> };
export type RpcErrorBody = { jsonrpc: "2.0"; id: Id; error: { code: number; message: string } };

export type ParsedRpcRequest =
  | { ok: true; payload: RpcCall | RpcCall[]; calls: number }
  | { ok: false; status: number; body: RpcErrorBody };

// JSON-RPC 2.0 error codes.
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;

export function rpcError(id: Id, code: number, message: string): RpcErrorBody {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

const fail = (status: number, id: Id, code: number, message: string): ParsedRpcRequest => ({
  ok: false,
  status,
  body: rpcError(id, code, message),
});

/** A well-formed call with an id (notifications aren't forwarded), or null. Copies only the JSON-RPC fields. */
function toCall(value: unknown): RpcCall | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { jsonrpc, id, method, params } = value as Record<string, unknown>;
  if (jsonrpc !== "2.0" || typeof method !== "string") return null;
  if (typeof id !== "string" && typeof id !== "number") return null;
  if (params !== undefined && (typeof params !== "object" || params === null)) return null;
  const call: RpcCall = { jsonrpc: "2.0", id, method };
  if (params !== undefined) call.params = params as RpcCall["params"];
  return call;
}

/** Vets a raw request body: size, JSON, JSON-RPC shape, batch size and the method allow-list. */
export function parseRpcRequest(text: string): ParsedRpcRequest {
  if (new TextEncoder().encode(text).length > MAX_RPC_BODY_BYTES) {
    return fail(413, null, INVALID_REQUEST, "Request too large");
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail(400, null, PARSE_ERROR, "Parse error");
  }

  const batch = Array.isArray(json);
  const items: unknown[] = Array.isArray(json) ? json : [json];
  if (items.length === 0) return fail(400, null, INVALID_REQUEST, "Empty batch");
  if (items.length > MAX_RPC_BATCH) return fail(400, null, INVALID_REQUEST, `Batch over ${MAX_RPC_BATCH} calls`);

  const calls: RpcCall[] = [];
  for (const item of items) {
    const call = toCall(item);
    if (!call) return fail(400, null, INVALID_REQUEST, "Invalid request");
    if (!RPC_ALLOWED_METHODS.has(call.method)) {
      return fail(403, batch ? null : call.id, METHOD_NOT_FOUND, `Method not allowed: ${call.method}`);
    }
    calls.push(call);
  }
  return { ok: true, payload: batch ? calls : calls[0], calls: calls.length };
}
