import { describe, expect, it } from "vitest";

import {
  executionReviewChecks,
  marketReviewChecks,
  QUOTE_MAX_AGE_MS,
  reviewVerdict,
  type ExecutionReviewInput,
  type MarketReviewInput,
  type ReviewCheck,
} from "@/lib/hedge-review";

const NOW = 1_800_000_000_000;
const byKey = (checks: ReviewCheck[], key: string) => checks.find((c) => c.key === key)!;

// 0.001% an hour ≈ 8.8% APR.
const marketRow: NonNullable<MarketReviewInput["row"]> = {
  avgHourlyRate: 0.00001,
  hourlyRate: 0.00001,
  flags: [],
  openInterestUsd: 500_000,
  volume24hUsd: 800_000,
  asset: { key: "coin:sol", kind: "coin", symbol: "SOL", name: "Solana", image: "" },
};
const market = (over: Partial<MarketReviewInput> = {}): MarketReviewInput => ({
  fetch: "ready",
  row: marketRow,
  lines: [{ key: "exit", label: "Exit liquidity", state: "pass", detail: "" }],
  freshness: { market: "live", quotes: "live", history: "live" },
  ...over,
});

// $1,000 buys 5 SOL at $200, Phoenix marks $200.
const execution = (over: Partial<ExecutionReviewInput> = {}): ExecutionReviewInput => ({
  nowMs: NOW,
  symbol: "SOL",
  amountUsd: 1000,
  leverage: 2,
  marketMax: 3,
  limitsKnown: true,
  markPriceUsd: 200,
  hourlyRate: 0.00001,
  wallet: true,
  activation: "activated",
  quote: { status: "ready", priceImpactPct: 0.001, tokensOut: "5000000000", decimals: 9, quotedAt: NOW - 5_000 },
  balances: { status: "ready", usdc: 2_000, sol: 0.1 },
  collateral: { status: "ready", idleMarginUsd: 0 },
  slippageBps: 100,
  ...over,
});

describe("marketReviewChecks", () => {
  it("passes a paying, liquid, live market and keeps CoinGecko's lines", () => {
    const checks = marketReviewChecks(market());
    expect(checks.map((c) => c.status)).toEqual(["passed", "passed", "passed", "passed", "passed"]);
    expect(reviewVerdict(checks)).toEqual({ state: "clear" });
  });

  it("fails a market whose 7-day funding is negative", () => {
    const checks = marketReviewChecks(market({ row: { ...marketRow, avgHourlyRate: -0.00001, hourlyRate: -0.00001 } }));
    expect(byKey(checks, "funding").status).toBe("failed");
    expect(reviewVerdict(checks).state).toBe("blocked");
  });

  it("warns when shorts pay right now though the average earns", () => {
    expect(byKey(marketReviewChecks(market({ row: { ...marketRow, hourlyRate: -0.00001 } })), "funding").status).toBe("warning");
  });

  it("maps CoinGecko warnings and missing data, and warns under the open interest and volume floors", () => {
    const checks = marketReviewChecks(
      market({
        row: { ...marketRow, openInterestUsd: 40_000, volume24hUsd: 45_000 },
        lines: [
          { key: "lasting", label: "Will it last", state: "warn", detail: "" },
          { key: "basis", label: "Entry basis", state: "none", detail: "" },
        ],
      })
    );
    expect(byKey(checks, "lasting").status).toBe("warning");
    expect(byKey(checks, "basis").status).toBe("unavailable");
    expect(byKey(checks, "openInterest").status).toBe("warning");
    expect(byKey(checks, "volume").status).toBe("warning");
    expect(reviewVerdict(checks).state).toBe("acknowledge");
  });

  it("fails stale market data and warns when the refresh failed", () => {
    expect(byKey(marketReviewChecks(market({ freshness: { market: "stale", quotes: "live", history: "live" } })), "freshness").status).toBe("failed");
    expect(byKey(marketReviewChecks(market({ fetch: "error" })), "freshness").status).toBe("warning");
    expect(byKey(marketReviewChecks(market({ freshness: { market: null, quotes: null, history: null } })), "freshness").status).toBe("unavailable");
  });

  it("shows every check as Checking while the fresh data loads", () => {
    const checks = marketReviewChecks(market({ fetch: "checking" }));
    expect(checks.every((c) => c.status === "checking")).toBe(true);
    expect(reviewVerdict(checks)).toEqual({ state: "checking" });
  });

  it("fails a market that's no longer listed", () => {
    expect(marketReviewChecks(market({ row: null }))[0].status).toBe("failed");
  });

  it("warns on a closed stock market", () => {
    const stock = { ...marketRow, flags: ["marketClosed" as const], asset: { ...marketRow.asset, kind: "rwa" as const } };
    expect(byKey(marketReviewChecks(market({ row: stock })), "hours").status).toBe("warning");
  });
});

describe("executionReviewChecks", () => {
  it("passes everything but the final transaction, which stays Pending until Sign rebuilds and simulates it", () => {
    const checks = executionReviewChecks(execution());
    expect(checks.filter((c) => c.status !== "passed").map((c) => [c.key, c.status])).toEqual([["build", "pending"]]);
    expect(byKey(checks, "build")).toMatchObject({ label: "Final transaction", detail: "Rebuilt with a fresh quote and tested right before your wallet opens." });
    expect(reviewVerdict(checks)).toEqual({ state: "clear" });
  });

  it("sizes the short in whole lots and matches the buy to it", () => {
    expect(byKey(executionReviewChecks(execution()), "size").detail).toBe(
      "Short ≈ 5.0000 SOL ($1,000) on Phoenix, rounded down to whole lots. The buy is the same dollar size as the short."
    );
  });

  it("warns on an ageing quote and fails a stale one", () => {
    const quote = (age: number) => ({ status: "ready" as const, priceImpactPct: 0.001, tokensOut: "5000000000", decimals: 9, quotedAt: NOW - age });
    expect(byKey(executionReviewChecks(execution({ quote: quote(60_000) })), "quote").status).toBe("warning");
    expect(byKey(executionReviewChecks(execution({ quote: quote(QUOTE_MAX_AGE_MS + 1) })), "quote").status).toBe("failed");
  });

  it("fails price impact at the slippage tolerance and warns past half of it", () => {
    const impact = (p: number) => byKey(executionReviewChecks(execution({ quote: { status: "ready", priceImpactPct: p, tokensOut: "5000000000", decimals: 9, quotedAt: NOW } })), "impact");
    expect(impact(0.01).status).toBe("failed");
    expect(impact(0.006).status).toBe("warning");
    expect(impact(0.001).status).toBe("passed");
  });

  it("fails when the wallet's USDC can't cover the spot and the margin free collateral doesn't", () => {
    // $1,000 spot + $500 margin at 2×, $200 of it already free on Phoenix: $1,300 needed.
    expect(byKey(executionReviewChecks(execution({ balances: { status: "ready", usdc: 1_299, sol: 0.1 }, collateral: { status: "ready", idleMarginUsd: 200 } })), "usdc").status).toBe("failed");
    expect(byKey(executionReviewChecks(execution({ balances: { status: "ready", usdc: 1_300, sol: 0.1 }, collateral: { status: "ready", idleMarginUsd: 200 } })), "usdc").status).toBe("passed");
    // Unknown collateral counts the full margin.
    expect(byKey(executionReviewChecks(execution({ balances: { status: "ready", usdc: 1_300, sol: 0.1 }, collateral: { status: "error" } })), "usdc").status).toBe("failed");
  });

  it("fails leverage over Phoenix's limit at this size", () => {
    const checks = executionReviewChecks(execution({ leverage: 3, marketMax: 2 }));
    expect(byKey(checks, "leverage").status).toBe("failed");
    expect(reviewVerdict(checks).state).toBe("blocked");
  });

  it("fails an account Phoenix hasn't activated and waits for a missing wallet", () => {
    expect(byKey(executionReviewChecks(execution({ activation: "inactive" })), "activation").status).toBe("failed");
    const none = executionReviewChecks(execution({ wallet: false, activation: "disconnected", balances: { status: "idle" }, collateral: { status: "idle" } }));
    expect(byKey(none, "wallet").status).toBe("failed");
    expect(byKey(none, "usdc").status).toBe("pending");
  });

  it("fails a Jupiter price too far from Phoenix's and warns when the short starts below spot", () => {
    expect(byKey(executionReviewChecks(execution({ markPriceUsd: 220 })), "basis").status).toBe("failed");
    // −1% basis ≈ 4.2 days of 0.001%/h funding, past the 2-day limit.
    expect(byKey(executionReviewChecks(execution({ markPriceUsd: 198 })), "basis").status).toBe("warning");
    expect(byKey(executionReviewChecks(execution({ markPriceUsd: null })), "basis").status).toBe("unavailable");
  });

  it("marks the quote's checks unavailable when Jupiter fails, and the quote itself failed", () => {
    const checks = executionReviewChecks(execution({ quote: { status: "error" } }));
    expect(byKey(checks, "quote").status).toBe("failed");
    expect(byKey(checks, "impact").status).toBe("unavailable");
  });

  it("fails a wallet without SOL for fees", () => {
    expect(byKey(executionReviewChecks(execution({ balances: { status: "ready", usdc: 5_000, sol: 0 } })), "sol").status).toBe("failed");
  });
});
