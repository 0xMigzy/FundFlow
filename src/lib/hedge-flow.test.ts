import { WalletSignTransactionError } from "@solana/wallet-adapter-base";
import { describe, expect, it } from "vitest";
import confirmedStatus from "./__fixtures__/hedge/signature-status-confirmed.json";
import failedStatus from "./__fixtures__/hedge/signature-status-failed.json";
import type { HedgeFailure } from "./hedge";
import {
  buildRequest,
  CANCELLED_MESSAGE,
  checkRequest,
  confirmationOutcome,
  EXPIRED_NOTICE,
  hedgeFlow,
  isExpiredSendError,
  isPreflightRefusal,
  isWalletRejection,
  MAX_EXCLUDED_DEXES,
  NOT_LANDED_MESSAGE,
  parseBuildResponse,
  parseSimulationCheck,
  recordRequest,
  revertedMessage,
  SIGNED_TOO_LATE_NOTICE,
  signedTooLate,
  startFlow,
  WALLET_NOT_OPENED,
  withExcludedDex,
  type FlowBuild,
  type FlowEvent,
  type FlowState,
} from "./hedge-flow";

const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SIG_1 = "5wHu1qwD7q5ifaN5nwdcDqNFo53GJqa7nLp2BeeEpcHCusb4GzARz4GjgzsEHMkBMgCJMGa6GSQ1VG96Exv8kt2W";
const SIG_2 = "3QkTq8mJ1d5bBpY8xpGxVwkpcsTGh7ZbD2zU1oCQx3xGmN7r2iHkL9tE4vW6sAaFbYcRdUeJfKgPhQnMoSpLrTuV";
const params = { symbol: "SOL", amountUsd: 1_000, leverage: 2 };
const tx = { networkFeeLamports: 10_000, computeUnitLimit: 400_000, unitsConsumed: 310_000, bytes: 1_040, accounts: 48, staticAccounts: 14, lookupAccounts: 34 };
const frame = { ok: true as const, transaction: "AQ==", lastValidBlockHeight: "400000000", expiresAt: 31_000, quotedAt: 1_000 };

// $1,000 at a $200 mark: 4.99 SOL-PERP in whole lots of 0.01, and the swap buys that $998 of spot.
const open: FlowBuild = {
  ...frame,
  flow: "open",
  legs: ["compute", "spot", "short"],
  quote: {
    ...tx,
    symbol: "SOL",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    usdcInUnits: "998000000",
    tokensOutUnits: "4990000000",
    minTokensOutUnits: "4940100000",
    priceImpactPct: 0.0004,
    route: "direct",
    baseUnits: "4.99",
    lotSize: "0.01",
    multiplier: 1,
    markPriceUsd: 200,
    priceLimitUsd: 198,
    notionalUsd: 998,
    marginUnits: "499000000",
    depositUnits: "499000000",
    mismatch: 0,
    worstMismatch: -0.01,
    leverage: 2,
    liquidation: { priceUsd: 294, rise: 0.47 },
  },
};
const close: FlowBuild = {
  ...frame,
  flow: "close",
  legs: ["compute", "short", "spot"],
  quote: {
    ...tx,
    symbol: "SOL",
    kind: "hedge",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    baseUnits: "4.99",
    markPriceUsd: 201,
    priceLimitUsd: 203,
    withdrawUnits: "490000000",
    tokensInUnits: "4990000000",
    usdcOutUnits: "1002000000",
    minUsdcOutUnits: "992000000",
    route: "direct",
    mismatch: 0,
  },
};
const withdraw: FlowBuild = { ...frame, flow: "withdraw", legs: ["compute", "short"], quote: { ...tx, withdrawUnits: "120000000" } };

const run = (state: FlowState, ...events: FlowEvent[]) => events.reduce(hedgeFlow, state);
/** Preview → Sign → fresh build → last check passed: the wallet is open. */
const toSigning = (build: FlowBuild): FlowEvent[] => [{ type: "quoted", result: build }, { type: "sign" }, { type: "quoted", result: build }, { type: "checked" }];
const routeFailed = { type: "checkFailed", expired: false, message: "Pool route failed.", reason: "routeFailed", excludeDex: "Whirlpool" } as const;
/** A build route's JSON body: the flow tag is the client's, not the server's. */
const wire = (build: FlowBuild): unknown => JSON.parse(JSON.stringify({ ...build, flow: undefined }));

describe("wallet and send errors", () => {
  it("recognises a rejected signature, whatever the wallet calls it", () => {
    expect(isWalletRejection(new WalletSignTransactionError("User rejected the request."))).toBe(true);
    expect(isWalletRejection({ code: 4001, message: "Request rejected" })).toBe(true);
    expect(isWalletRejection(new WalletSignTransactionError("Approval Denied"))).toBe(true);
    expect(isWalletRejection(new WalletSignTransactionError("Transaction is too large"))).toBe(false);
    expect(isWalletRejection(new Error("Network request failed"))).toBe(false);
  });

  it("recognises a send that came too late for its blockhash", () => {
    expect(isExpiredSendError(new Error("failed to send transaction: Transaction simulation failed: Blockhash not found"))).toBe(true);
    expect(isExpiredSendError(new Error("Signature has expired: block height exceeded."))).toBe(true);
    expect(isExpiredSendError(new Error("Transaction simulation failed: Error processing Instruction 8"))).toBe(false);
  });

  it("tells a preflight refusal (nothing sent) from a network error (maybe sent)", () => {
    expect(isPreflightRefusal(new Error("failed to send transaction: Transaction simulation failed: Error processing Instruction 4"))).toBe(true);
    expect(isPreflightRefusal(new Error("Preflight check failed"))).toBe(true);
    expect(isPreflightRefusal(new TypeError("Failed to fetch"))).toBe(false);
    expect(isPreflightRefusal(new Error("502 Bad Gateway"))).toBe(false);
  });
});

describe("parseBuildResponse", () => {
  it("accepts its flow's build and a plain refusal", () => {
    expect(parseBuildResponse("open", wire(open))).toEqual(open);
    const funds = { ok: false, kind: "funds", message: "You need 15 more USDC." };
    expect(parseBuildResponse("open", funds)).toEqual(funds);
  });

  it("refuses another flow's quote, so a close is never previewed as an open", () => {
    expect(parseBuildResponse("close", wire(open))).toBeNull();
    expect(parseBuildResponse("open", wire(close))).toBeNull();
    expect(parseBuildResponse("withdraw", wire(open))).toBeNull();
    expect(parseBuildResponse("close", wire(close))).toMatchObject({ flow: "close" });
  });

  it("falls back to one quote lifetime before expiry only when quotedAt is missing", () => {
    const older = { ...(wire(withdraw) as object), quotedAt: undefined };
    expect(parseBuildResponse("withdraw", older)).toMatchObject({ quotedAt: withdraw.expiresAt - 30_000 });
    expect(parseBuildResponse("withdraw", { ...older, quotedAt: "soon" })).toBeNull();
  });

  it("refuses anything else, such as an error page or a bare error", () => {
    expect(parseBuildResponse("open", null)).toBeNull();
    expect(parseBuildResponse("open", { error: "Too many requests" })).toBeNull();
    expect(parseBuildResponse("open", { ok: true, transaction: 1 })).toBeNull();
    expect(parseBuildResponse("open", { ok: false, kind: "funds" })).toBeNull();
  });
});

describe("parseSimulationCheck", () => {
  it("reads /api/hedge/simulate's verdict", () => {
    expect(parseSimulationCheck({ ok: true, unitsConsumed: 284_452 })).toEqual({ ok: true });
    expect(parseSimulationCheck({ ok: false, expired: true, message: "The quote expired." })).toEqual({
      ok: false,
      expired: true,
      message: "The quote expired.",
      reason: "other",
    });
    const route = { ok: false, expired: false, message: "Pool route failed, trying another route.", reason: "routeFailed", excludeDex: "Whirlpool" };
    expect(parseSimulationCheck(route)).toEqual(route);
  });

  it("refuses anything else, so the wallet stays closed", () => {
    expect(parseSimulationCheck({ error: "Solana RPC isn't answering" })).toBeNull();
    expect(parseSimulationCheck(null)).toBeNull();
  });
});

describe("confirmationOutcome", () => {
  // getSignatureStatuses, recorded for a Phoenix trade that landed and one that failed on-chain.
  it("reports a landed transaction", () => {
    expect(confirmationOutcome({ status: confirmedStatus.value[0], blockHeight: 1, lastValidBlockHeight: 2 })).toBe("landed");
  });

  it("reports a transaction that failed on-chain as reverted", () => {
    expect(confirmationOutcome({ status: failedStatus.value[0], blockHeight: 1, lastValidBlockHeight: 2 })).toBe("reverted");
  });

  it("keeps waiting while the blockhash is still valid, then calls it expired", () => {
    expect(confirmationOutcome({ status: null, blockHeight: 100, lastValidBlockHeight: 100 })).toBe("pending");
    expect(confirmationOutcome({ status: { confirmationStatus: "processed", err: null }, blockHeight: 99, lastValidBlockHeight: 100 })).toBe("pending");
    expect(confirmationOutcome({ status: null, blockHeight: 101, lastValidBlockHeight: 100 })).toBe("expired");
  });
});

describe("opening a hedge: one transaction, one signature", () => {
  it("quotes, previews, rebuilds on Sign, checks, signs, confirms and records once", () => {
    const quoting = startFlow("open");
    expect(buildRequest(quoting, WALLET, params)).toEqual({ endpoint: "/api/hedge", body: { wallet: WALLET, symbol: "SOL", amountUsd: 1_000, leverage: 2 } });
    let s = hedgeFlow(quoting, { type: "quoted", result: open });
    expect(s.phase).toBe("preview");
    expect(buildRequest(s, WALLET, params)).toBeNull();
    s = hedgeFlow(s, { type: "sign" });
    expect(s.phase).toBe("refreshing");
    // Sign builds a fresh transaction: the preview's is never signed.
    expect(buildRequest(s, WALLET, params)?.endpoint).toBe("/api/hedge");
    s = hedgeFlow(s, { type: "quoted", result: open });
    expect(s.phase).toBe("checking");
    s = hedgeFlow(s, { type: "checked" });
    expect(s.phase).toBe("signing");
    s = hedgeFlow(s, { type: "sent", signature: SIG_1 });
    expect(s).toMatchObject({ phase: "confirming", signature: SIG_1, submitted: [SIG_1] });
    s = hedgeFlow(s, { type: "landed" });
    expect(s).toMatchObject({ phase: "recording", stalled: false });
    expect(recordRequest(s)).toEqual({ signature: SIG_1, step: "open", symbol: "SOL", leverage: 2 });
    s = hedgeFlow(s, { type: "recorded" });
    expect(s).toMatchObject({ phase: "done", signature: SIG_1 });
  });

  it("goes back to the preview with nothing sent when the wallet is declined", () => {
    const signing = run(startFlow("open"), ...toSigning(open));
    expect(hedgeFlow(signing, { type: "rejected" })).toMatchObject({ phase: "preview", notice: CANCELLED_MESSAGE, submitted: [] });
  });

  it("checks the open's notional and leverage against Phoenix's live limits", () => {
    const checking = run(startFlow("open"), { type: "quoted", result: open }, { type: "sign" }, { type: "quoted", result: open });
    expect(checkRequest(checking)).toEqual({
      transaction: "AQ==",
      legs: ["compute", "spot", "short"],
      flow: "open",
      step: "open",
      quotedAt: 1_000,
      hedge: { symbol: "SOL", amountUsd: 998, leverage: 2 },
    });
    expect(checkRequest(hedgeFlow(checking, { type: "checked" }))).toBeNull();
  });

  it("says a reverted transaction executed neither leg", () => {
    const confirming = run(startFlow("open"), ...toSigning(open), { type: "sent", signature: SIG_1 });
    const failed = hedgeFlow(confirming, { type: "reverted" });
    expect(failed).toMatchObject({ phase: "failed", signature: SIG_1, message: revertedMessage("open") });
    expect(revertedMessage("open")).toMatch(/neither leg executed/);
    expect(revertedMessage("withdraw")).not.toMatch(/leg/);
    expect(hedgeFlow(failed, { type: "requote" }).phase).toBe("quoting");
  });

  it("waits for FundFlow to see it, and Try again records again", () => {
    const recording = run(startFlow("open"), ...toSigning(open), { type: "sent", signature: SIG_1 }, { type: "landed" });
    const stalled = hedgeFlow(recording, { type: "recordStalled" });
    expect(recordRequest(stalled)).toBeNull();
    expect(recordRequest(hedgeFlow(stalled, { type: "retryRecord" }))).toMatchObject({ signature: SIG_1 });
  });
});

describe("closing and withdrawing", () => {
  it("closes in one transaction and records the close", () => {
    expect(buildRequest(startFlow("close"), WALLET, params)).toEqual({ endpoint: "/api/hedge/close", body: { wallet: WALLET, symbol: "SOL" } });
    const done = run(startFlow("close"), ...toSigning(close), { type: "sent", signature: SIG_1 }, { type: "landed" });
    expect(recordRequest(done)).toEqual({ signature: SIG_1, step: "close", symbol: "SOL" });
    expect(checkRequest(run(startFlow("close"), { type: "quoted", result: close }, { type: "sign" }, { type: "quoted", result: close }))).not.toHaveProperty("hedge");
  });

  it("withdraws with the wallet alone and records it under USDC", () => {
    expect(buildRequest(startFlow("withdraw"), WALLET, params)).toEqual({ endpoint: "/api/hedge/withdraw", body: { wallet: WALLET } });
    const recording = run(startFlow("withdraw"), ...toSigning(withdraw), { type: "sent", signature: SIG_1 }, { type: "landed" });
    expect(recordRequest(recording)).toEqual({ signature: SIG_1, step: "withdraw", symbol: "USDC" });
  });
});

describe("sending", () => {
  it("confirms an uncertain send on-chain before anything else: landed, reverted or expired", () => {
    const signing = run(startFlow("open"), ...toSigning(open));
    const uncertain = hedgeFlow(signing, { type: "sendUncertain", signature: SIG_1 });
    expect(uncertain).toMatchObject({ phase: "confirming", signature: SIG_1, submitted: [SIG_1] });
    // No Try again while its status is unknown.
    expect(hedgeFlow(uncertain, { type: "requote" })).toBe(uncertain);
    expect(hedgeFlow(uncertain, { type: "landed" }).phase).toBe("recording");
    expect(hedgeFlow(uncertain, { type: "reverted" })).toMatchObject({ phase: "failed", message: revertedMessage("open") });
    expect(hedgeFlow(uncertain, { type: "sendExpired" })).toMatchObject({ phase: "failed", message: NOT_LANDED_MESSAGE, signature: SIG_1 });
  });

  it("fails with nothing sent when Solana refuses it in preflight", () => {
    const signing = run(startFlow("open"), ...toSigning(open));
    const refused = hedgeFlow(signing, { type: "sendFailed", message: "Solana refused the transaction in its final check, so nothing was sent." });
    expect(refused).toMatchObject({ phase: "failed", submitted: [] });
    expect(refused).not.toHaveProperty("signature");
  });

  it("never sends or confirms the same signature twice", () => {
    const signing = run(startFlow("open"), ...toSigning(open));
    const confirming = hedgeFlow(signing, { type: "sent", signature: SIG_1 });
    // A second report for a sent transaction changes nothing.
    expect(hedgeFlow(confirming, { type: "sent", signature: SIG_1 })).toBe(confirming);
    // Never landed: a fresh build can't reuse that signature.
    const again = run(confirming, { type: "sendExpired" }, { type: "requote" }, ...toSigning(open));
    expect(again).toMatchObject({ phase: "signing", submitted: [SIG_1] });
    expect(hedgeFlow(again, { type: "sendUncertain", signature: SIG_1 })).toBe(again);
    expect(hedgeFlow(again, { type: "sent", signature: SIG_2 })).toMatchObject({ phase: "confirming", submitted: [SIG_1, SIG_2] });
  });
});

describe("time limits", () => {
  it("doesn't send a signature that sat in the wallet 30 s or outlived its quote", () => {
    expect(signedTooLate({ openedAt: 0, now: 29_000, expiresAt: 31_000 })).toBe(false);
    expect(signedTooLate({ openedAt: 0, now: 30_001, expiresAt: 31_000 })).toBe(true);
    expect(signedTooLate({ openedAt: 50_000, now: 62_000, expiresAt: 31_000 })).toBe(true);
  });

  it("quotes again after a slow signature, with nothing sent", () => {
    const signing = run(startFlow("open"), ...toSigning(open));
    expect(hedgeFlow(signing, { type: "signedTooLate" })).toMatchObject({ phase: "quoting", notice: SIGNED_TOO_LATE_NOTICE, submitted: [] });
  });

  it("quotes again when the blockhash expires: in the preview, at the check, on send", () => {
    const preview = hedgeFlow(startFlow("open"), { type: "quoted", result: open });
    expect(hedgeFlow(preview, { type: "expired" })).toMatchObject({ phase: "quoting", notice: EXPIRED_NOTICE });
    const checking = run(preview, { type: "sign" }, { type: "quoted", result: open });
    const expiredCheck = { type: "checkFailed", expired: true, reason: "expired", message: "The quote expired." } as const;
    expect(hedgeFlow(checking, expiredCheck)).toMatchObject({ phase: "quoting", notice: EXPIRED_NOTICE });
    const signing = hedgeFlow(checking, { type: "checked" });
    expect(hedgeFlow(signing, { type: "sendExpired" })).toMatchObject({ phase: "quoting", notice: EXPIRED_NOTICE });
    const expiredBuild: HedgeFailure = { ok: false, kind: "expired", message: "The quote expired." };
    expect(hedgeFlow(startFlow("open"), { type: "quoted", result: expiredBuild })).toMatchObject({ phase: "quoting", notice: EXPIRED_NOTICE });
  });

  it("calls a sent transaction that never landed before its blockhash expired a failure, not a rebuild", () => {
    const confirming = run(startFlow("close"), ...toSigning(close), { type: "sent", signature: SIG_1 });
    expect(hedgeFlow(confirming, { type: "sendExpired" })).toMatchObject({ phase: "failed", message: NOT_LANDED_MESSAGE, signature: SIG_1 });
  });
});

describe("the last check before the wallet", () => {
  it("blocks with the wallet unopened and routes around the failing DEX on Try again", () => {
    const checking = run(startFlow("open"), { type: "quoted", result: open }, { type: "sign" }, { type: "quoted", result: open });
    const blocked = hedgeFlow(checking, routeFailed);
    expect(blocked).toMatchObject({ phase: "blocked", kind: "simulation", reason: "routeFailed", message: `Pool route failed. ${WALLET_NOT_OPENED}` });
    expect(blocked.excludeDexes).toEqual(["Whirlpool"]);
    const again = hedgeFlow(blocked, { type: "requote" });
    expect(again.phase).toBe("quoting");
    expect(buildRequest(again, WALLET, params)?.body).toEqual({ wallet: WALLET, symbol: "SOL", amountUsd: 1_000, leverage: 2, excludeDexes: ["Whirlpool"] });
  });

  it("never sends DEXes to a withdrawal, which has no swap", () => {
    const checking = run(startFlow("withdraw"), { type: "quoted", result: withdraw }, { type: "sign" }, { type: "quoted", result: withdraw });
    const blocked = hedgeFlow(checking, routeFailed);
    expect(blocked.excludeDexes).toEqual([]);
    expect(buildRequest(hedgeFlow(blocked, { type: "requote" }), WALLET, params)?.body).toEqual({ wallet: WALLET });
  });

  it("takes a build's own simulation refusal the same way", () => {
    const refusal: HedgeFailure = { ok: false, kind: "simulation", message: "Pool route failed.", reason: "routeFailed", excludeDex: "Raydium" };
    expect(hedgeFlow(startFlow("close"), { type: "quoted", result: refusal })).toMatchObject({ phase: "blocked", excludeDexes: ["Raydium"] });
  });

  it("blocks a mismatch refusal with its own kind", () => {
    const mismatch: HedgeFailure = { ok: false, kind: "mismatch", message: "Spot and short would differ by 3%." };
    expect(hedgeFlow(startFlow("open"), { type: "quoted", result: mismatch })).toMatchObject({ phase: "blocked", kind: "mismatch" });
  });

  it("excludes each DEX once, up to the routes' limit", () => {
    expect(withExcludedDex(["A"], "A")).toEqual(["A"]);
    const full = Array.from({ length: MAX_EXCLUDED_DEXES }, (_, i) => `D${i}`);
    expect(withExcludedDex(full, "New")).toEqual(full);
  });

  it("ignores events that don't belong to the current phase, or another flow's build", () => {
    const quoting = startFlow("open");
    expect(hedgeFlow(quoting, { type: "landed" })).toBe(quoting);
    expect(hedgeFlow(quoting, { type: "quoted", result: close })).toBe(quoting);
    const preview = hedgeFlow(quoting, { type: "quoted", result: open });
    expect(hedgeFlow(preview, { type: "rejected" })).toBe(preview);
    expect(hedgeFlow(preview, { type: "checked" })).toBe(preview);
    expect(hedgeFlow(preview, { type: "sent", signature: SIG_1 })).toBe(preview);
  });
});
