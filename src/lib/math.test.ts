import { describe, expect, it } from "vitest";
import { fundingAprFromHourlyRate } from "./math";

describe("fundingAprFromHourlyRate", () => {
  it("annualises an hourly rate over 24 × 365 hours", () => {
    expect(fundingAprFromHourlyRate(0.0001)).toBeCloseTo(0.876, 12);
  });

  it("keeps the sign when shorts pay longs", () => {
    expect(fundingAprFromHourlyRate(-0.00005)).toBeCloseTo(-0.438, 12);
  });

  it("returns zero for a zero rate", () => {
    expect(fundingAprFromHourlyRate(0)).toBe(0);
  });
});
