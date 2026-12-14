import { describe, expect, it } from "vitest";

import { checksPassed, costAt, ticketFees } from "@/components/earn/figures";
import type { CheckLine, CheckState } from "@/components/scanner/check-list";
import type { SpotRow } from "@/lib/scanner-model";

const line = (key: CheckLine["key"], state: CheckState): CheckLine => ({ key, label: key, short: key, state, detail: "" });

// 0.001% an hour ≈ 8.76% a year.
const HOURLY = 0.00001;
const row = (key: string, over: Partial<SpotRow> = {}): SpotRow =>
  ({ key, avgHourlyRate: HOURLY, feesBps: 20, perpFeesBps: 12, stakingYield: null, capitalPerDollar: 2, grade: "A", ...over }) as SpotRow;

describe("checksPassed", () => {
  it("counts every passed check out of all of them", () => {
    expect(checksPassed([line("lasting", "pass"), line("exit", "pass"), line("basis", "pass"), line("peg", "pass")])).toBe("4/4");
  });

  it("doesn't count a warning or missing data as passed", () => {
    expect(checksPassed([line("lasting", "warn"), line("exit", "pass"), line("basis", "none")])).toBe("1/3");
  });
});

describe("costAt", () => {
  it("prices the round trip at the size and the days of average funding that pay it back", () => {
    const c = costAt(row("a"), 1000);
    expect(c.costUsd).toBeCloseTo(2, 9);
    // $1,000 × 0.001% × 24 = $0.24 a day.
    expect(c.breakEvenDays).toBeCloseTo(2 / 0.24, 6);
    expect(costAt(row("a", { avgHourlyRate: 0 }), 1000).breakEvenDays).toBeNull();
  });
});

describe("ticketFees", () => {
  it("adds half of Phoenix's round trip to the swap's price impact for the entry", () => {
    const f = ticketFees(row("a"), 1000, 2, 0.001, null);
    expect(f.perpFeesUsd).toBeCloseTo(1.2, 9);
    // 20 bps in all, 12 of them Phoenix's: the Jupiter round trip is the other 8.
    expect(f.feesUsd).toBeCloseTo(2, 9);
    expect(f.spotFeesUsd).toBeCloseTo(0.8, 9);
    expect(f.priceImpactUsd).toBeCloseTo(1, 9);
    expect(f.entryCostUsd).toBeCloseTo(1.6, 9);
    expect(f.marginUsd).toBeCloseTo(500, 9);
    expect(f.capitalUsd).toBeCloseTo(1500, 9);
    expect(f.walletNeededUsd).toBeCloseTo(1500, 9);
  });

  it("takes the margin from free Phoenix collateral first", () => {
    expect(ticketFees(row("a"), 1000, 2, null, 200).walletNeededUsd).toBeCloseTo(1300, 9);
    expect(ticketFees(row("a"), 1000, 2, null, 800).walletNeededUsd).toBeCloseTo(1000, 9);
  });

  it("leaves the entry cost open until the swap is quoted", () => {
    expect(ticketFees(row("a"), 1000, 1, null, null).entryCostUsd).toBeNull();
  });
});
