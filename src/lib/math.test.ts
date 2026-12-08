import { describe, expect, it } from "vitest";
import {
  aprChangePoints,
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  formatAge,
  formatDays,
  formatInteger,
  formatPercent,
  formatPoints,
  formatUsd,
  fundingAprFromHourlyRate,
  fundingFlipped,
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  mean,
  netApr,
  netExposureUsd,
  roundTripCostUsd,
  secondsSince,
  shareOfMax,
  spotPerpFeesUsd,
  spreadApr,
  spreadPerDayUsd,
  usdAsBps,
} from "./math";

// The worked examples on the design's methodology page: JUP hedge on Phoenix,
// $1,000 per side, funding 0.0060% an hour.
const HOURLY = 0.00006;

describe("rates", () => {
  it("converts CoinGecko percent-per-interval funding to a fraction per hour", () => {
    expect(hourlyRateFromPercent(0.006, 1)).toBeCloseTo(HOURLY, 15);
    expect(hourlyRateFromPercent(0.01, 8)).toBeCloseTo(0.0000125, 15);
  });

  it("annualises an hourly rate over 24 × 365 hours (design: ≈ 52.6% a year)", () => {
    expect(fundingAprFromHourlyRate(HOURLY)).toBeCloseTo(0.5256, 12);
    expect(fundingAprFromHourlyRate(-0.00005)).toBeCloseTo(-0.438, 12);
    expect(fundingAprFromHourlyRate(0)).toBe(0);
  });

  it("computes the perp + perp spread (design: 43.8% − 9.2% = 34.6%)", () => {
    expect(spreadApr(0.438, 0.092)).toBeCloseTo(0.346, 12);
  });

  it("measures APR changes in percentage points", () => {
    expect(aprChangePoints(0.58, 0.22)).toBeCloseTo(36, 10);
    expect(aprChangePoints(0.31, 0.52)).toBeCloseTo(-21, 10);
  });

  it("detects a funding flip only when the sign changes", () => {
    expect(fundingFlipped(-0.05, 0.1)).toBe(true);
    expect(fundingFlipped(0.05, -0.1)).toBe(true);
    expect(fundingFlipped(0.05, 0.1)).toBe(false);
    expect(fundingFlipped(0, 0.1)).toBe(false);
  });

  it("averages values and returns null for none", () => {
    expect(mean([0.1, 0.2, 0.6])).toBeCloseTo(0.3, 12);
    expect(mean([])).toBeNull();
  });
});

describe("money", () => {
  it("computes funding per day (design: $1,000 × 0.0060% × 24 ≈ $1.44)", () => {
    expect(dailyFundingUsd(1000, HOURLY)).toBeCloseTo(1.44, 12);
    expect(fundingOverDaysUsd(1000, HOURLY, 7)).toBeCloseTo(10.08, 12);
  });

  it("computes spread per day (design: $10,000 × 34.6% ÷ 365 ≈ $9.48)", () => {
    expect(spreadPerDayUsd(10_000, 0.346)).toBeCloseTo(9.4795, 4);
  });

  it("converts between basis points and dollars (design: 43 bps on $1,000 = $4.30)", () => {
    expect(bpsOfUsd(1000, 43)).toBeCloseTo(4.3, 12);
    expect(usdAsBps(4.3, 1000)).toBeCloseTo(43, 12);
  });

  it("prices the spot round trip as money in minus money out", () => {
    expect(roundTripCostUsd(1000, 998.154613)).toBeCloseTo(1.845387, 9);
  });

  it("adds perp fees both ways, the perp spread and the spot round trip", () => {
    const fees = spotPerpFeesUsd({
      amountUsd: 1000,
      perpTakerFeeBps: 3.5,
      perpSpreadPercent: 0.05,
      spotRoundTripUsd: 1.85,
    });
    // 7 bps of perp fees ($0.70) + 0.05% spread ($0.50) + $1.85 spot.
    expect(fees).toBeCloseTo(3.05, 12);
  });

  it("computes break-even days (design: $4.30 ÷ $1.44 ≈ 3.0 days)", () => {
    expect(breakEvenDays(4.3, 1.44)).toBeCloseTo(2.986, 3);
  });

  it("has no break-even when funding earns nothing or costs money", () => {
    expect(breakEvenDays(4.3, 0)).toBeNull();
    expect(breakEvenDays(4.3, -1)).toBeNull();
  });

  it("computes net APR over a 7-day hold (design: ≈ 30.1%)", () => {
    const apr = netApr({ amountUsd: 1000, hourlyRate: HOURLY, feesUsd: 4.3, holdDays: 7 });
    expect(apr).toBeCloseTo(((10.08 - 4.3) / 1000) * (365 / 7), 12);
    expect(apr).toBeCloseTo(0.3014, 4);
  });

  it("goes negative when fees exceed a week of funding", () => {
    expect(netApr({ amountUsd: 1000, hourlyRate: 0.000001, feesUsd: 5, holdDays: 7 })).toBeLessThan(0);
  });

  it("nets equal legs to zero exposure", () => {
    expect(netExposureUsd(1000, 1000)).toBe(0);
  });

  it("scales bar widths against the largest value", () => {
    expect(shareOfMax(0.381, 0.526)).toBeCloseTo(0.7243, 4);
    expect(shareOfMax(0.6, 0.5)).toBe(1);
    expect(shareOfMax(-0.1, 0.5)).toBe(0);
    expect(shareOfMax(0.1, 0)).toBe(0);
  });

  it("counts whole seconds since a timestamp and never goes negative", () => {
    expect(secondsSince(1_000, 13_999)).toBe(12);
    expect(secondsSince(5_000, 1_000)).toBe(0);
  });
});

describe("formatting", () => {
  it("formats percentages with one decimal and an optional sign", () => {
    expect(formatPercent(0.5256)).toBe("52.6%");
    expect(formatPercent(0.3014, { signed: true })).toBe("+30.1%");
    expect(formatPercent(-0.042, { signed: true })).toBe("−4.2%");
    expect(formatPercent(-0.042)).toBe("−4.2%");
    expect(formatPercent(0.00004, { signed: true })).toBe("0.0%");
    expect(formatPercent(-0.00004)).toBe("0.0%");
  });

  it("formats dollars with cents only when there are cents", () => {
    expect(formatUsd(1.44)).toBe("$1.44");
    expect(formatUsd(1000)).toBe("$1,000");
    expect(formatUsd(10_000)).toBe("$10,000");
    expect(formatUsd(9.4795)).toBe("$9.48");
    expect(formatUsd(0.5)).toBe("$0.50");
    expect(formatUsd(5.78, { signed: true })).toBe("+$5.78");
    expect(formatUsd(-2.15)).toBe("−$2.15");
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.001, { signed: true })).toBe("+$0.00");
  });

  it("formats integers, points, days and ages", () => {
    expect(formatInteger(14)).toBe("14");
    expect(formatInteger(1234.4)).toBe("1,234");
    expect(formatPoints(36.4)).toBe("36 points");
    expect(formatPoints(-21)).toBe("21 points");
    expect(formatPoints(1)).toBe("1 point");
    expect(formatDays(2.986)).toBe("3 days");
    expect(formatDays(1.2)).toBe("1 day");
    expect(formatDays(0.4)).toBe("under a day");
    expect(formatAge(12)).toBe("12s");
    expect(formatAge(185)).toBe("3m");
    expect(formatAge(7300)).toBe("2h");
  });
});
