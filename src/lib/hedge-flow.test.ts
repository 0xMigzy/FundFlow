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
  isWalletRejection,
  MAX_EXCLUDED_DEXES,
  parseBuildResponse,
  parseSimulationCheck,
  recordRequest,
  REVERTED_MESSAGE,
  SIGNED_TOO_LATE_NOTICE,
  signedTooLate,
  startFlow,
  stepStatuses,
  unhedgedMessage,
  WALLET_NOT_OPENED,
  withExcludedDex,
  type FlowEvent,
  type FlowState,
  type StepBuild,
} from "./hedge-flow";

const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SIG_1 = "5wHu1qwD7q5ifaN5nwdcDqNFo53GJqa7nLp2BeeEpcHCusb4GzARz4GjgzsEHMkBMgCJMGa6GSQ1VG96Exv8kt2W";
const SIG_2 = "3QkTq8mJ1d5bBpY8xpGxVwkpcsTGh7ZbD2zU1oCQx3xGmN7r2iHkL9tE4vW6sAaFbYcRdUeJfKgPhQnMoSpLrTuV";
const params = { symbol: "SOL", amountUsd: 1_000, leverage: 2 };
const tx = { networkFeeLamports: 10_000, computeUnitLimit: 200_000, bytes: 900, accounts: 30 };
const frame = { ok: true as const, transaction: "AQ==", legs: [], lastValidBlockHeight: "400000000", expiresAt: 31_000, quotedAt: 1_000 };

const openSpot: StepBuild = {
  ...frame,
  step: "openSpot",
  legs: ["compute", "spot"],
  quote: {
    ...tx,
    symbol: "SOL",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    usdcInUnits: "1000000000",
    tokensOutUnits: "5000000000",
    minTokensOutUnits: "4975000000",
    route: "direct",
    markPriceUsd: 200,
    leverage: 2,
    plannedDepositUnits: "500000000",
    liquidation: { priceUsd: 294, rise: 0.47 },
  },
};
const openShort: StepBuild = {
  ...frame,
  step: "openShort",
  legs: ["compute", "short"],
  quote: { ...tx, symbol: "SOL", baseUnits: "4.99", markPriceUsd: 200.5, priceLimitUsd: 198.5, depositUnits: "500000000", leverage: 2, liquidation: null },
};
const closeShort: StepBuild = {
  ...frame,
  step: "closeShort",
  legs: ["compute", "short"],
  quote: { ...tx, symbol: "SOL", baseUnits: "4.99", markPriceUsd: 201, priceLimitUsd: 203, withdrawUnits: "490000000" },
};
const closeSpot: StepBuild = {
  ...frame,
  step: "closeSpot",
  legs: ["compute", "spot"],
  quote: {
    ...tx,
    symbol: "SOL",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    tokensInUnits: "5000000000",
    usdcOutUnits: "1004000000",
    minUsdcOutUnits: "999000000",
    route: "direct",
  },
};

const run = (state: FlowState, ...events: FlowEvent[]) => events.reduce(hedgeFlow, state);
/** A step from its build to recorded: Sign → fresh build → check → wallet → sent → landed → recorded. */
const signThrough = (build: StepBuild, signature: string): FlowEvent[] => [
  { type: "quoted", result: build },
  { type: "checked" },
  { type: "sent", signature },
  { type: "landed" },
  { type: "recorded" },
];
const routeFailed = { type: "checkFailed", expired: false, message: "Pool route failed.", reason: "routeFailed", excludeDex: "Whirlpool" } as const;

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
});

describe("parseBuildResponse", () => {
  it("accepts a step's build and a plain refusal", () => {
    const { step, ...body } = openSpot;
    expect(parseBuildResponse(step, JSON.parse(JSON.stringify(body)))).toEqual(openSpot);
    const funds = { ok: false, kind: "funds", message: "You need 15 more USDC." };
    expect(parseBuildResponse("openSpot", funds)).toEqual(funds);
  });

  it("refuses another step's quote, so a short is never previewed as a buy", () => {
    expect(parseBuildResponse("openSpot", openShort)).toBeNull();
    expect(parseBuildResponse("openShort", openShort)).toMatchObject({ step: "openShort" });
  });

  it("falls back to one quote lifetime before expiry only when quotedAt is missing", () => {
    const older = { ...closeSpot, quotedAt: undefined };
    expect(parseBuildResponse("closeSpot", older)).toMatchObject({ quotedAt: closeSpot.expiresAt - 30_000 });
    expect(parseBuildResponse("closeSpot", { ...older, quotedAt: "soon" })).toBeNull();
  });

  it("refuses anything else, such as an error page or a bare error", () => {
    expect(parseBuildResponse("openSpot", null)).toBeNull();
    expect(parseBuildResponse("openSpot", { error: "Too many requests" })).toBeNull();
    expect(parseBuildResponse("openSpot", { ok: true, transaction: 1 })).toBeNull();
    expect(parseBuildResponse("openSpot", { ok: false, kind: "funds" })).toBeNull();
  });
});

describe("parseSimulationCheck", () => {
  it("reads /api/hedge/simulate's verdict", () => {
    expect(parseSimulationCheck({ ok: true, unitsConsumed: 284_452, loadedAccountsDataSize: 12_320_121 })).toEqual({ ok: true });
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

describe("opening: buy, then short", () => {
  it("runs both signatures and records each with its own step", () => {
    let s = run(startFlow("open"), { type: "quoted", result: openSpot });
    expect(s).toMatchObject({ step: "openSpot", phase: "preview" });
    s = hedgeFlow(s, { type: "sign" });
    expect(s.phase).toBe("refreshing");
    s = run(s, { type: "quoted", result: openSpot }, { type: "checked" }, { type: "sent", signature: SIG_1 }, { type: "landed" });
    expect(recordRequest(s)).toEqual({ signature: SIG_1, step: "openSpot", symbol: "SOL" });
    s = hedgeFlow(s, { type: "recorded" });
    // Step 2 builds without a preview: the person already agreed to both.
    expect(s).toMatchObject({ step: "openShort", phase: "refreshing" });
    s = run(s, { type: "quoted", result: openShort }, { type: "checked" }, { type: "sent", signature: SIG_2 }, { type: "landed" });
    expect(recordRequest(s)).toEqual({ signature: SIG_2, step: "openShort", symbol: "SOL", leverage: 2 });
    s = hedgeFlow(s, { type: "recorded" });
    expect(s.phase).toBe("done");
    expect(s.landed.map((l) => [l.step, l.signature])).toEqual([
      ["openSpot", SIG_1],
      ["openShort", SIG_2],
    ]);
    expect(stepStatuses(s, "SOL").map((x) => `Step ${x.position} of ${x.of}: ${x.title} · ${x.status}`)).toEqual([
      "Step 1 of 2: Buy SOL on Jupiter · Done",
      "Step 2 of 2: Short SOL on Phoenix · Done",
    ]);
  });

  it("builds step 2 only once step 1 is recorded", () => {
    const recording = run(startFlow("open"), { type: "quoted", result: openSpot }, { type: "sign" }, ...signThrough(openSpot, SIG_1).slice(0, 4));
    expect(recording).toMatchObject({ step: "openSpot", phase: "recording" });
    expect(buildRequest(recording, WALLET, params)).toBeNull();
    // A step-2 build arriving early is ignored.
    expect(hedgeFlow(recording, { type: "quoted", result: openShort })).toBe(recording);
    // FundFlow can't see it yet: still no step 2, and Try again records again.
    const stalled = hedgeFlow(recording, { type: "recordStalled" });
    expect(buildRequest(stalled, WALLET, params)).toBeNull();
    expect(recordRequest(stalled)).toBeNull();
    expect(recordRequest(hedgeFlow(stalled, { type: "retryRecord" }))).toMatchObject({ signature: SIG_1 });
    const recorded = hedgeFlow(recording, { type: "recorded" });
    expect(buildRequest(recorded, WALLET, params)).toEqual({ endpoint: "/api/hedge/open/short", body: { wallet: WALLET, symbol: "SOL", leverage: 2 } });
  });

  it("asks for the buy with its size and leverage, and re-checks live limits for both steps", () => {
    expect(buildRequest(startFlow("open"), WALLET, params)).toEqual({
      endpoint: "/api/hedge/open/spot",
      body: { wallet: WALLET, symbol: "SOL", amountUsd: 1_000, leverage: 2 },
    });
    const checking = run(startFlow("open", "openSpot", true), { type: "quoted", result: openSpot });
    expect(checkRequest(checking)).toMatchObject({ flow: "open", step: "openSpot", hedge: { symbol: "SOL", amountUsd: 1_000, leverage: 2 } });
    const short = run(startFlow("open", "openShort", true), { type: "quoted", result: openShort });
    expect(checkRequest(short)).toMatchObject({ step: "openShort", hedge: { symbol: "SOL", amountUsd: 4.99 * 200.5, leverage: 2 } });
  });

  const afterBuy = run(startFlow("open"), { type: "quoted", result: openSpot }, { type: "sign" }, ...signThrough(openSpot, SIG_1));

  it("offers Retry short or Sell back to USDC when step 2 is declined in the wallet", () => {
    const declined = run(afterBuy, { type: "quoted", result: openShort }, { type: "checked" }, { type: "rejected" });
    expect(declined).toMatchObject({ step: "openShort", phase: "recovery", message: CANCELLED_MESSAGE });
    expect(unhedgedMessage("spotOnly", "5 SOL")).toBe("You hold 5 SOL without a short. Price moves now affect you.");

    const retried = hedgeFlow(declined, { type: "recover", action: "retryShort" });
    expect(retried).toMatchObject({ step: "openShort", phase: "refreshing" });
    expect(run(retried, ...signThrough(openShort, SIG_2)).phase).toBe("done");

    const sellBack = hedgeFlow(declined, { type: "recover", action: "sellBack" });
    expect(sellBack).toMatchObject({ step: "closeSpot", phase: "refreshing" });
    expect(buildRequest(sellBack, WALLET, params)).toEqual({ endpoint: "/api/hedge/close/spot", body: { wallet: WALLET, symbol: "SOL" } });
    const sold = run(sellBack, ...signThrough(closeSpot, SIG_2));
    expect(sold.phase).toBe("done");
    expect(stepStatuses(sold, "SOL").map((x) => x.title)).toEqual(["Buy SOL on Jupiter", "Sell SOL on Jupiter"]);
  });

  it("goes to the recovery, not back to step 1, when step 2 fails anywhere", () => {
    const building = { type: "quoted", result: { ok: false, kind: "funds", message: "Not enough SOL." } } as const;
    expect(hedgeFlow(afterBuy, building)).toMatchObject({ phase: "recovery", message: "Not enough SOL." });
    const checking = hedgeFlow(afterBuy, { type: "quoted", result: openShort });
    expect(hedgeFlow(checking, routeFailed)).toMatchObject({ phase: "recovery", message: `Pool route failed. ${WALLET_NOT_OPENED}` });
    const confirming = run(checking, { type: "checked" }, { type: "sent", signature: SIG_2 });
    expect(hedgeFlow(confirming, { type: "reverted" })).toMatchObject({ phase: "recovery", message: REVERTED_MESSAGE, signature: SIG_2 });
    // Keep it is a close's way out only.
    const declined = run(checking, { type: "checked" }, { type: "rejected" });
    expect(hedgeFlow(declined, { type: "recover", action: "keep" })).toBe(declined);
  });

  it("goes back to the preview when step 1 is declined: nothing is held yet", () => {
    const signing = run(startFlow("open"), { type: "quoted", result: openSpot }, { type: "sign" }, { type: "quoted", result: openSpot }, { type: "checked" });
    expect(hedgeFlow(signing, { type: "rejected" })).toMatchObject({ step: "openSpot", phase: "preview", notice: CANCELLED_MESSAGE });
    const confirming = hedgeFlow(signing, { type: "sent", signature: SIG_1 });
    expect(hedgeFlow(confirming, { type: "reverted" })).toMatchObject({ phase: "failed", message: REVERTED_MESSAGE, signature: SIG_1 });
  });
});

describe("closing: short first, then sell", () => {
  const afterShort = run(startFlow("close"), { type: "quoted", result: closeShort }, { type: "sign" }, ...signThrough(closeShort, SIG_1));

  it("closes the short, then sells the spot", () => {
    expect(buildRequest(startFlow("close"), WALLET, params)).toEqual({ endpoint: "/api/hedge/close/short", body: { wallet: WALLET, symbol: "SOL" } });
    expect(afterShort).toMatchObject({ step: "closeSpot", phase: "refreshing" });
    const done = run(afterShort, ...signThrough(closeSpot, SIG_2));
    expect(done.phase).toBe("done");
    expect(stepStatuses(done, "SOL").map((x) => [x.title, x.signature])).toEqual([
      ["Close the SOL short on Phoenix", SIG_1],
      ["Sell SOL on Jupiter", SIG_2],
    ]);
  });

  it("offers Retry sell or Keep it when the sale fails", () => {
    const failed = run(afterShort, { type: "quoted", result: closeSpot }, { type: "checked" }, { type: "sendFailed", message: "Solana refused it." });
    expect(failed).toMatchObject({ step: "closeSpot", phase: "recovery", message: "Solana refused it." });
    expect(unhedgedMessage("closing", "5 SOL")).toBe("Your short is closed. You still hold 5 SOL.");

    const retried = hedgeFlow(failed, { type: "recover", action: "retrySell" });
    expect(retried).toMatchObject({ step: "closeSpot", phase: "refreshing" });
    expect(run(retried, ...signThrough(closeSpot, SIG_2)).phase).toBe("done");

    expect(hedgeFlow(failed, { type: "recover", action: "keep" })).toMatchObject({ phase: "kept" });
    // A close never shorts again.
    expect(hedgeFlow(failed, { type: "recover", action: "retryShort" })).toBe(failed);
  });

  it("starts at the sale from Portfolio, previewed first, with the same recovery", () => {
    const fromPortfolio = startFlow("close", "closeSpot");
    expect(fromPortfolio).toMatchObject({ step: "closeSpot", phase: "quoting" });
    const preview = hedgeFlow(fromPortfolio, { type: "quoted", result: closeSpot });
    expect(preview.phase).toBe("preview");
    const signing = run(preview, { type: "sign" }, { type: "quoted", result: closeSpot }, { type: "checked" });
    expect(hedgeFlow(signing, { type: "rejected" }).phase).toBe("recovery");
  });
});

describe("time limits", () => {
  it("doesn't send a signature that sat in the wallet 30 s or outlived its quote", () => {
    expect(signedTooLate({ openedAt: 0, now: 29_000, expiresAt: 31_000 })).toBe(false);
    expect(signedTooLate({ openedAt: 0, now: 30_001, expiresAt: 31_000 })).toBe(true);
    expect(signedTooLate({ openedAt: 50_000, now: 62_000, expiresAt: 31_000 })).toBe(true);
  });

  it("rebuilds after a slow signature: step 1 previews again, step 2 checks and opens the wallet again", () => {
    const signing1 = run(startFlow("open"), { type: "quoted", result: openSpot }, { type: "sign" }, { type: "quoted", result: openSpot }, { type: "checked" });
    expect(hedgeFlow(signing1, { type: "signedTooLate" })).toMatchObject({ step: "openSpot", phase: "quoting", notice: SIGNED_TOO_LATE_NOTICE });
    const signing2 = run(startFlow("open", "openShort", true), { type: "quoted", result: openShort }, { type: "checked" });
    const rebuilt = hedgeFlow(signing2, { type: "signedTooLate" });
    expect(rebuilt).toMatchObject({ step: "openShort", phase: "refreshing", notice: SIGNED_TOO_LATE_NOTICE });
    expect(hedgeFlow(rebuilt, { type: "quoted", result: openShort }).phase).toBe("checking");
  });

  it("rebuilds when the blockhash expires: in the preview, at the check, on send or while confirming", () => {
    const preview = hedgeFlow(startFlow("open"), { type: "quoted", result: openSpot });
    expect(hedgeFlow(preview, { type: "expired" })).toMatchObject({ phase: "quoting", notice: EXPIRED_NOTICE });
    const checking = hedgeFlow(startFlow("close", "closeSpot", true), { type: "quoted", result: closeSpot });
    const expiredCheck = { type: "checkFailed", expired: true, reason: "expired", message: "The quote expired." } as const;
    expect(hedgeFlow(checking, expiredCheck)).toMatchObject({ phase: "refreshing", notice: EXPIRED_NOTICE });
    const signing = hedgeFlow(checking, { type: "checked" });
    expect(hedgeFlow(signing, { type: "sendExpired" })).toMatchObject({ phase: "refreshing", notice: EXPIRED_NOTICE });
    const confirming = hedgeFlow(signing, { type: "sent", signature: SIG_2 });
    expect(hedgeFlow(confirming, { type: "sendExpired" })).toMatchObject({ step: "closeSpot", phase: "refreshing" });
    const expiredBuild: HedgeFailure = { ok: false, kind: "expired", message: "The quote expired." };
    expect(hedgeFlow(startFlow("open"), { type: "quoted", result: expiredBuild })).toMatchObject({ phase: "quoting", notice: EXPIRED_NOTICE });
  });
});

describe("the last check before the wallet", () => {
  it("blocks step 1 with the reason and routes around the failing DEX on Try again", () => {
    const checking = run(startFlow("open"), { type: "quoted", result: openSpot }, { type: "sign" }, { type: "quoted", result: openSpot });
    const blocked = hedgeFlow(checking, routeFailed);
    expect(blocked).toMatchObject({ phase: "blocked", kind: "simulation", reason: "routeFailed", message: `Pool route failed. ${WALLET_NOT_OPENED}` });
    expect(blocked.excludeDexes).toEqual(["Whirlpool"]);
    const again = hedgeFlow(blocked, { type: "requote" });
    expect(buildRequest(again, WALLET, params)?.body).toMatchObject({ excludeDexes: ["Whirlpool"] });
  });

  it("routes step 2's sale around the failing DEX on Retry sell, but never sends DEXes to Phoenix", () => {
    const afterShort = run(startFlow("close"), { type: "quoted", result: closeShort }, { type: "sign" }, ...signThrough(closeShort, SIG_1));
    const recovery = run(afterShort, { type: "quoted", result: closeSpot }, routeFailed);
    expect(recovery).toMatchObject({ phase: "recovery", excludeDexes: ["Whirlpool"] });
    const retry = hedgeFlow(recovery, { type: "recover", action: "retrySell" });
    expect(buildRequest(retry, WALLET, params)?.body).toEqual({ wallet: WALLET, symbol: "SOL", excludeDexes: ["Whirlpool"] });
    // A Phoenix step's failure names no DEX to route around.
    const short = hedgeFlow(startFlow("open", "openShort", true), { type: "quoted", result: openShort });
    expect(hedgeFlow(short, routeFailed).excludeDexes).toEqual([]);
  });

  it("takes a build's own simulation refusal the same way", () => {
    const refusal: HedgeFailure = { ok: false, kind: "simulation", message: "Pool route failed.", reason: "routeFailed", excludeDex: "Raydium" };
    expect(hedgeFlow(startFlow("open"), { type: "quoted", result: refusal })).toMatchObject({ phase: "blocked", excludeDexes: ["Raydium"] });
  });

  it("excludes each DEX once, up to the routes' limit", () => {
    expect(withExcludedDex(["A"], "A")).toEqual(["A"]);
    const full = Array.from({ length: MAX_EXCLUDED_DEXES }, (_, i) => `D${i}`);
    expect(withExcludedDex(full, "New")).toEqual(full);
  });

  it("ignores events that don't belong to the current phase", () => {
    const quoting = startFlow("open");
    expect(hedgeFlow(quoting, { type: "landed" })).toBe(quoting);
    const preview = hedgeFlow(quoting, { type: "quoted", result: openSpot });
    expect(hedgeFlow(preview, { type: "rejected" })).toBe(preview);
    expect(hedgeFlow(preview, { type: "checked" })).toBe(preview);
    expect(hedgeFlow(preview, { type: "recover", action: "retryShort" })).toBe(preview);
  });
});
