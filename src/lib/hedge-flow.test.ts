import { WalletSignTransactionError } from "@solana/wallet-adapter-base";
import { describe, expect, it } from "vitest";
import confirmedStatus from "./__fixtures__/hedge/signature-status-confirmed.json";
import failedStatus from "./__fixtures__/hedge/signature-status-failed.json";
import type { HedgeBuild } from "./hedge";
import {
  CANCELLED_MESSAGE,
  confirmationOutcome,
  EXPIRED_NOTICE,
  hedgeFlow,
  isExpiredSendError,
  isWalletRejection,
  parseHedgeResponse,
  parseSimulationCheck,
  REVERTED_MESSAGE,
  SIGNED_TOO_LATE_NOTICE,
  WALLET_NOT_OPENED,
  type Built,
  type HedgeFlowState,
} from "./hedge-flow";

const built: Built<Extract<HedgeBuild, { ok: true }>["quote"]> = {
  ok: true,
  transaction: "AQ==",
  legs: ["compute", "compute", "compute", "spot", "short"],
  lastValidBlockHeight: "400000000",
  expiresAt: 31_000,
  quotedAt: 1_000,
  quote: {
    symbol: "SOL",
    amountUsd: 10,
    spot: { usdcIn: "10000000", tokensOut: "164612832", minTokensOut: "162966704", decimals: 9, priceImpactPct: 0 },
    short: { baseUnits: "0.16", lotSize: "0.01", markPriceUsd: 60.77, priceLimitUsd: 60.16 },
    usdcUnits: "20000000",
    networkFeeLamports: 10_896,
    computeUnitLimit: 362_842,
    bytes: 1_100,
    accounts: 40,
    leverage: 1,
    maxLeverage: 5,
    liquidationPriceUsd: 119.16,
    liquidationRise: 0.9608,
  },
};
const preview: HedgeFlowState = { step: "preview", build: built };
const signing: HedgeFlowState = { step: "signing", build: built };
const refreshing: HedgeFlowState = { step: "refreshing", build: built };
const fresh = { ...built, transaction: "Ag==", quotedAt: 40_000, expiresAt: 70_000 };
const SIGNATURE = "5wHu1qwD7q5ifaN5nwdcDqNFo53GJqa7nLp2BeeEpcHCusb4GzARz4GjgzsEHMkBMgCJMGa6GSQ1VG96Exv8kt2W";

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

describe("parseHedgeResponse", () => {
  it("accepts a built hedge and a plain refusal from /api/hedge", () => {
    expect(parseHedgeResponse(JSON.parse(JSON.stringify(built)))).toEqual(built);
    const funds = { ok: false, kind: "funds", message: "You need 15 more USDC." };
    expect(parseHedgeResponse(funds)).toEqual(funds);
  });

  it("falls back to one quote lifetime before expiry only when quotedAt is missing", () => {
    const { quotedAt, ...older } = built;
    expect(quotedAt).toBe(1_000);
    expect(parseHedgeResponse(older)).toMatchObject({ quotedAt: built.expiresAt - 30_000 });
    expect(parseHedgeResponse({ ...built, quotedAt: 12_345 })).toMatchObject({ quotedAt: 12_345 });
    expect(parseHedgeResponse({ ...built, quotedAt: "soon" })).toBeNull();
  });

  it("refuses anything else, such as an error page or a bare error", () => {
    expect(parseHedgeResponse(null)).toBeNull();
    expect(parseHedgeResponse({ error: "Too many requests" })).toBeNull();
    expect(parseHedgeResponse({ ok: true, transaction: 1 })).toBeNull();
    expect(parseHedgeResponse({ ok: false, kind: "funds" })).toBeNull();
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
  it("reports a landed hedge", () => {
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

describe("hedgeFlow", () => {
  it("shows the preview once the hedge is built and checked", () => {
    expect(hedgeFlow({ step: "quoting" }, { type: "quoted", result: built })).toEqual(preview);
  });

  it("re-quotes on its own when the preview's quote expires", () => {
    expect(hedgeFlow(preview, { type: "expired" })).toEqual({ step: "quoting", notice: EXPIRED_NOTICE });
  });

  it("re-quotes when the build itself came back expired", () => {
    const expired: HedgeBuild = { ok: false, kind: "expired", message: "The quote expired." };
    expect(hedgeFlow({ step: "quoting" }, { type: "quoted", result: expired })).toEqual({ step: "quoting", notice: EXPIRED_NOTICE });
  });

  it("blocks signing with the plain reason: short on funds", () => {
    const funds: HedgeBuild = { ok: false, kind: "funds", message: "You need 15 more USDC." };
    expect(hedgeFlow({ step: "quoting" }, { type: "quoted", result: funds })).toEqual({
      step: "blocked",
      kind: "funds",
      message: "You need 15 more USDC.",
    });
  });

  it("blocks signing with the plain reason: failed simulation", () => {
    const sim: HedgeBuild = { ok: false, kind: "simulation", message: "Phoenix can't fill the whole short." };
    expect(hedgeFlow({ step: "quoting" }, { type: "quoted", result: sim })).toMatchObject({ step: "blocked", kind: "simulation" });
  });

  it("rebuilds on Sign, then simulates the new transaction, and only a pass opens the wallet", () => {
    expect(hedgeFlow(preview, { type: "sign" })).toEqual(refreshing);
    const checking = hedgeFlow(refreshing, { type: "quoted", result: fresh });
    expect(checking).toEqual({ step: "checking", build: fresh });
    expect(hedgeFlow(checking, { type: "checked" })).toEqual({ step: "signing", build: fresh });
  });

  it("blocks when the rebuild on Sign fails, and re-quotes when it expired", () => {
    const funds: HedgeBuild = { ok: false, kind: "funds", message: "You need 15 more USDC." };
    expect(hedgeFlow(refreshing, { type: "quoted", result: funds })).toEqual({ step: "blocked", kind: "funds", message: funds.message });
    expect(hedgeFlow(refreshing, { type: "quoteFailed", message: "Couldn't reach FundFlow." })).toEqual({
      step: "blocked",
      kind: "error",
      message: "Couldn't reach FundFlow.",
    });
    const expired: HedgeBuild = { ok: false, kind: "expired", message: "The quote expired." };
    expect(hedgeFlow(refreshing, { type: "quoted", result: expired })).toEqual({ step: "quoting", notice: EXPIRED_NOTICE });
  });

  it("shows why the last check failed, with its reason and failing DEX, and never opens the wallet", () => {
    const checking: HedgeFlowState = { step: "checking", build: built };
    const message = "Pool route failed, trying another route.";
    expect(hedgeFlow(checking, { type: "checkFailed", expired: false, message, reason: "routeFailed", excludeDex: "Whirlpool" })).toEqual({
      step: "blocked",
      kind: "simulation",
      message: `${message} ${WALLET_NOT_OPENED}`,
      reason: "routeFailed",
      excludeDex: "Whirlpool",
    });
  });

  it("re-quotes when the last check finds the blockhash expired", () => {
    const checking: HedgeFlowState = { step: "checking", build: built };
    expect(hedgeFlow(checking, { type: "checkFailed", expired: true, reason: "expired", message: "The quote expired." })).toEqual({
      step: "quoting",
      notice: EXPIRED_NOTICE,
    });
  });

  it("goes back to the preview with 'Cancelled. Nothing was sent.' when the wallet rejects", () => {
    expect(hedgeFlow(signing, { type: "rejected" })).toEqual({ step: "preview", build: built, notice: CANCELLED_MESSAGE });
  });

  it("re-quotes without sending when the signature took too long in the wallet", () => {
    expect(hedgeFlow(signing, { type: "signedTooLate" })).toEqual({ step: "quoting", notice: SIGNED_TOO_LATE_NOTICE });
    expect(hedgeFlow(preview, { type: "signedTooLate" })).toEqual(preview);
  });

  it("re-quotes when the signed transaction's blockhash expired before it was sent", () => {
    expect(hedgeFlow(signing, { type: "sendExpired" })).toEqual({ step: "quoting", notice: EXPIRED_NOTICE });
  });

  it("finishes with the signature when the hedge lands", () => {
    const confirming = hedgeFlow(signing, { type: "sent", signature: SIGNATURE });
    expect(confirming).toEqual({ step: "confirming", build: built, signature: SIGNATURE });
    expect(hedgeFlow(confirming, { type: "landed" })).toEqual({ step: "done", signature: SIGNATURE });
  });

  it("says both legs were reverted when the transaction fails on-chain", () => {
    const confirming: HedgeFlowState = { step: "confirming", build: built, signature: SIGNATURE };
    expect(hedgeFlow(confirming, { type: "reverted" })).toEqual({ step: "failed", message: REVERTED_MESSAGE, signature: SIGNATURE });
    expect(REVERTED_MESSAGE).toBe("Nothing changed: both legs were reverted.");
  });

  it("ignores events that don't belong to the current step", () => {
    expect(hedgeFlow({ step: "quoting" }, { type: "landed" })).toEqual({ step: "quoting" });
    expect(hedgeFlow(preview, { type: "rejected" })).toEqual(preview);
    expect(hedgeFlow(preview, { type: "checked" })).toEqual(preview);
  });
});
