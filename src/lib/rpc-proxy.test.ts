import { describe, expect, it } from "vitest";

import { MAX_RPC_BATCH, MAX_RPC_BODY_BYTES, parseRpcRequest, RPC_ALLOWED_METHODS } from "./rpc-proxy";

const call = (method: string, id: number | string = 1, params: unknown = []) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });

describe("parseRpcRequest", () => {
  it.each([...RPC_ALLOWED_METHODS])("forwards %s", (method) => {
    const result = parseRpcRequest(call(method));
    expect(result).toEqual({ ok: true, calls: 1, payload: { jsonrpc: "2.0", id: 1, method, params: [] } });
  });

  it("allows exactly the wallet's methods", () => {
    expect([...RPC_ALLOWED_METHODS].sort()).toEqual([
      "getBalance",
      "getBlockHeight",
      "getLatestBlockhash",
      "getSignatureStatuses",
      "getSignaturesForAddress",
      "getTokenAccountsByOwner",
      "getTransaction",
      "sendTransaction",
      "simulateTransaction",
    ]);
  });

  it.each(["requestAirdrop", "getProgramAccounts", "getAccountInfo", "getbalance", "constructor", "__proto__", "toString"])(
    "refuses %s with a JSON-RPC error that names it",
    (method) => {
      const result = parseRpcRequest(call(method, "abc"));
      expect(result).toEqual({
        ok: false,
        status: 403,
        body: { jsonrpc: "2.0", id: "abc", error: { code: -32601, message: `Method not allowed: ${method}` } },
      });
    }
  );

  it("forwards a batch of allowed calls and counts them", () => {
    const body = `[${call("getBalance", 1)},${call("getLatestBlockhash", 2)}]`;
    const result = parseRpcRequest(body);
    expect(result.ok && result.calls).toBe(2);
    expect(result.ok && Array.isArray(result.payload)).toBe(true);
  });

  it("refuses the whole batch when one call isn't allowed", () => {
    const result = parseRpcRequest(`[${call("getBalance", 1)},${call("getProgramAccounts", 2)}]`);
    expect(result).toMatchObject({ ok: false, status: 403, body: { id: null, error: { code: -32601 } } });
  });

  it("refuses empty and oversized batches", () => {
    expect(parseRpcRequest("[]")).toMatchObject({ ok: false, status: 400, body: { error: { code: -32600 } } });
    const big = `[${Array.from({ length: MAX_RPC_BATCH + 1 }, (_, i) => call("getBalance", i)).join(",")}]`;
    expect(parseRpcRequest(big)).toMatchObject({ ok: false, status: 400, body: { error: { code: -32600 } } });
  });

  it("refuses bodies over the size limit before parsing them", () => {
    const huge = call("sendTransaction", 1, ["x".repeat(MAX_RPC_BODY_BYTES)]);
    expect(parseRpcRequest(huge)).toMatchObject({ ok: false, status: 413 });
  });

  it("answers malformed JSON with a parse error", () => {
    expect(parseRpcRequest("{nope")).toEqual({
      ok: false,
      status: 400,
      body: { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
    });
  });

  it.each([
    ["no jsonrpc version", { id: 1, method: "getBalance" }],
    ["wrong jsonrpc version", { jsonrpc: "1.0", id: 1, method: "getBalance" }],
    ["no id (a notification)", { jsonrpc: "2.0", method: "getBalance" }],
    ["a method that isn't a string", { jsonrpc: "2.0", id: 1, method: 7 }],
    ["params that aren't a list or object", { jsonrpc: "2.0", id: 1, method: "getBalance", params: "x" }],
    ["not an object", 42],
  ])("refuses a request with %s", (_, request) => {
    expect(parseRpcRequest(JSON.stringify(request))).toMatchObject({
      ok: false,
      status: 400,
      body: { error: { code: -32600 } },
    });
  });

  it("forwards only the JSON-RPC fields", () => {
    const result = parseRpcRequest(
      JSON.stringify({ jsonrpc: "2.0", id: 9, method: "getBalance", params: ["addr"], extra: "dropped" })
    );
    expect(result).toEqual({
      ok: true,
      calls: 1,
      payload: { jsonrpc: "2.0", id: 9, method: "getBalance", params: ["addr"] },
    });
  });
});
