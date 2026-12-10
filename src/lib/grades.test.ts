import { describe, expect, it } from "vitest";
import {
  gradeDataNote,
  pairBuildingNote,
  gradeMarket,
  gradePair,
  PAIR_A_MIN_HOURS,
  pairHistory,
  type GradeInput,
} from "./grades";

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

describe("pair grades", () => {
  const deep = { openInterestUsd: 5_000_000, volume24hUsd: 20_000_000, spreadPercent: 0.01 };
  const legs = [
    { role: "Short" as const, ...deep },
    { role: "Long" as const, ...deep },
  ];
  const hours = (n: number, short: number, long: number) => [Array(n).fill(short), Array(n).fill(long)] as const;

  it("grades the spread hour by hour where both legs have a rate", () => {
    const short = [0.00003, null, 0.00003, 0.00001];
    const long = [0.00001, 0.00001, null, 0.00002];
    expect(pairHistory(short, long)).toEqual({ hours: 2, spanHours: 4, positiveShare: 0.5, aprStdDev: expect.any(Number) });
    expect(pairHistory([null], [0.1])).toBeNull();
  });

  it("gives an A for a steady, liquid spread with 7 days of history", () => {
    const h = pairHistory(...hours(168, 0.00004, 0.00001));
    expect(gradePair({ history: h, legs, breakEvenDays: 2, marketClosed: null })).toEqual({ grade: "A", failed: [], hours: 168, spanHours: 168, capped: false });
    expect(gradeDataNote(168, 168, false)).toBeNull();
  });

  it("never gives an A on under 72 recorded hours, and says how many it used", () => {
    const h = pairHistory(...hours(50, 0.00004, 0.00001));
    const grade = gradePair({ history: h, legs, breakEvenDays: 2, marketClosed: null });
    expect(grade).toMatchObject({ grade: "B", hours: 50, capped: true });
    expect(gradeDataNote(grade.hours, grade.spanHours, grade.capped)).toBe("Grade from 50 of 50 hours recorded; an A needs 72.");
    expect(PAIR_A_MIN_HOURS).toBe(72);
    const enough = gradePair({ history: pairHistory(...hours(80, 0.00004, 0.00001)), legs, breakEvenDays: 2, marketClosed: null });
    expect(enough).toMatchObject({ grade: "A", capped: false });
    expect(gradeDataNote(80, 80, false)).toBe("Grade from 80 of 80 hours recorded.");
  });

  it("counts missing hours instead of filling them in: 31 of 46 hours recorded", () => {
    // 168 hourly slots ending now; the first recorded hour is 46 hours back and 15 of those hours are missing.
    const slots = (rate: number) => Array.from({ length: 168 }, (_, i) => (i < 122 || (i - 122) % 3 === 1 ? null : rate));
    const h = pairHistory(slots(0.00004), slots(0.00001))!;
    expect(h).toMatchObject({ hours: 31, spanHours: 46 });
    const grade = gradePair({ history: h, legs, breakEvenDays: 2, marketClosed: null });
    expect(grade).toMatchObject({ hours: 31, spanHours: 46 });
    expect(gradeDataNote(grade.hours, grade.spanHours, grade.capped)).toBe("Grade from 31 of 46 hours recorded; an A needs 72.");
  });

  it("waits for a day of history before grading at all", () => {
    const grade = gradePair({ history: pairHistory(...hours(20, 0.00004, 0.00001)), legs, breakEvenDays: 2, marketClosed: null });
    expect(grade.grade).toBeNull();
    expect(gradeDataNote(20, 20, false)).toBeNull();
    expect(pairBuildingNote(9, 46)).toBe("A pair gets a grade after 24 recorded hours on both venues; 9 of 46 hours recorded so far.");
    expect(pairBuildingNote(0, 0)).toBe("A pair gets a grade after 24 recorded hours on both venues; none recorded yet.");
  });

  it("fails the checks a pair misses: an unsteady spread, a thin leg, slow break-even, a closed market", () => {
    const flipping = pairHistory(
      Array.from({ length: 168 }, (_, i) => (i % 3 === 0 ? -0.0002 : 0.0001)),
      Array(168).fill(0)
    );
    const thinLong = [legs[0], { role: "Long" as const, openInterestUsd: 20_000, volume24hUsd: 20_000_000, spreadPercent: null }];
    const grade = gradePair({ history: flipping, legs: thinLong, breakEvenDays: 9, marketClosed: true });
    expect(grade.grade).toBe("C");
    expect(grade.failed.map((f) => f.check)).toEqual(["steady", "liquidity", "breakEven", "flags"]);
    expect(grade.failed[1].reason).toBe("Long leg: Open interest $20k (needs $100k).");
  });
});
