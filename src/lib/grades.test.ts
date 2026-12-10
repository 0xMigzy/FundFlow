import { describe, expect, it } from "vitest";
import { gradeMarket, type GradeInput } from "./grades";

const HOURS = 168;
// 0.0000125 per hour = 10.95% APR, the usual baseline rate.
const steadyWeek = Array.from({ length: HOURS }, () => 0.0000125);

/** A market that passes every check. */
const good: GradeInput = {
  history: steadyWeek,
  openInterestUsd: 2_000_000,
  volume24hUsd: 3_000_000,
  spreadPercent: 0.02,
  breakEvenDays: 2,
  marketClosed: null,
};

const failedChecks = (input: GradeInput) => gradeMarket(input).failed.map((f) => f.check);

describe("gradeMarket", () => {
  it("counts failed CoinGecko checks like the others", () => {
    const thin = { check: "exitLiquidity" as const, reason: "Thin exit liquidity." };
    expect(gradeMarket({ ...good, coingeckoFailed: [thin] })).toEqual({ grade: "B", failed: [thin] });
    expect(gradeMarket({ ...good, coingeckoFailed: [thin, { check: "peg", reason: "Peg gap." }] }).grade).toBe("C");
  });

  it("gives A (Low risk) when all four checks pass", () => {
    expect(gradeMarket(good)).toEqual({ grade: "A", failed: [] });
  });

  it("gives B when exactly one check fails, and names it", () => {
    const result = gradeMarket({ ...good, breakEvenDays: 6 });
    expect(result.grade).toBe("B");
    expect(result.failed.map((f) => f.check)).toEqual(["breakEven"]);
  });

  it("gives C when two or more checks fail", () => {
    expect(gradeMarket({ ...good, breakEvenDays: 6, marketClosed: true }).grade).toBe("C");
    expect(gradeMarket({ ...good, breakEvenDays: 6, marketClosed: true, openInterestUsd: 1 }).grade).toBe("C");
  });

  it("explains each failed check in words for the tooltip", () => {
    const { failed } = gradeMarket({ ...good, breakEvenDays: 6 });
    expect(failed[0].reason).toBe("Fees take 6 days to pay back (limit 5 days).");
  });

  describe("steady funding", () => {
    it("fails when shorts were paid in under 90% of the last 168 hours", () => {
      const mostlyPaid = steadyWeek.map((r, i) => (i < 20 ? -0.0000125 : r)); // 148 of 168 = 88%
      expect(failedChecks({ ...good, history: mostlyPaid })).toEqual(["steady"]);
      const enoughPaid = steadyWeek.map((r, i) => (i < 16 ? -0.0000125 : r)); // 152 of 168 = 90.5%
      expect(failedChecks({ ...good, history: enoughPaid })).toEqual([]);
    });

    it("fails when funding swings too much, even if it stays positive", () => {
      // Alternating 1.8% and 70% APR: always positive, std dev ≈ 34 APR points.
      const swinging = steadyWeek.map((_, i) => (i % 2 ? 0.00008 : 0.000002));
      expect(failedChecks({ ...good, history: swinging })).toEqual(["steady"]);
    });

    it("fails on all-zero funding: shorts were never paid", () => {
      const zeros = Array.from({ length: HOURS }, () => 0);
      const result = gradeMarket({ ...good, history: zeros, breakEvenDays: null });
      expect(result.grade).toBe("C");
      expect(result.failed.map((f) => f.check)).toEqual(["steady", "breakEven"]);
    });

    it("shows no grade while history is still building, but still reports other failures", () => {
      const result = gradeMarket({ ...good, history: null, marketClosed: true });
      expect(result.grade).toBeNull();
      expect(result.failed.map((f) => f.check)).toEqual(["flags"]);
    });
  });

  describe("liquidity", () => {
    it("fails below the open interest or 24h volume minimum", () => {
      expect(failedChecks({ ...good, openInterestUsd: 99_999 })).toEqual(["liquidity"]);
      expect(failedChecks({ ...good, volume24hUsd: 50_000 })).toEqual(["liquidity"]);
    });

    it("passes exactly at the minimums", () => {
      expect(failedChecks({ ...good, openInterestUsd: 100_000, volume24hUsd: 100_000 })).toEqual([]);
    });

    it("fails on a wide bid-ask spread and ignores a spread the venue doesn't report", () => {
      expect(failedChecks({ ...good, spreadPercent: 0.25 })).toEqual(["liquidity"]);
      expect(failedChecks({ ...good, spreadPercent: null })).toEqual([]);
    });
  });

  describe("break-even", () => {
    it("passes at exactly 5 days and fails just over", () => {
      expect(failedChecks({ ...good, breakEvenDays: 5 })).toEqual([]);
      expect(failedChecks({ ...good, breakEvenDays: 5.01 })).toEqual(["breakEven"]);
    });

    it("fails when funding never pays the fees back", () => {
      expect(gradeMarket({ ...good, breakEvenDays: null }).failed[0]).toEqual({
        check: "breakEven",
        reason: "Funding doesn't pay the fees back.",
      });
    });
  });

  describe("flags", () => {
    it("fails while the US stock market is closed, and passes when open or not a stock", () => {
      expect(failedChecks({ ...good, marketClosed: true })).toEqual(["flags"]);
      expect(failedChecks({ ...good, marketClosed: false })).toEqual([]);
      expect(failedChecks({ ...good, marketClosed: null })).toEqual([]);
    });

    it("explains the flag for the tooltip", () => {
      expect(gradeMarket({ ...good, marketClosed: true }).failed[0].reason).toBe("US market closed.");
    });
  });
});
