import { describe, expect, it } from "vitest";

import { capitalRange, efficientLeverageRange } from "@/components/earn/figures";
import type { SpotRow } from "@/lib/scanner-model";

// Only the margin token's haircut matters to these figures.
const efficient = (discountBps: number) => ({ marginOption: { discountBps } }) as unknown as SpotRow;

describe("capitalRange", () => {
  it("is size × 2 for the standard hedge at 1×", () => {
    expect(capitalRange("standard", [], 500)).toEqual({ min: 1000, max: 1000 });
  });

  it("spans the efficient margin tokens' haircuts at the size", () => {
    const rows = [efficient(2000), efficient(3500), efficient(2000)];
    expect(capitalRange("efficient", rows, 1000)).toEqual({ min: 1200, max: 1350 });
  });

  it("is null with no efficient rows", () => {
    expect(capitalRange("efficient", [], 1000)).toBeNull();
  });
});

describe("efficientLeverageRange", () => {
  it("is 1 ÷ (1 − haircut) across tokens", () => {
    const r = efficientLeverageRange([efficient(2000), efficient(3500)]);
    expect(r?.min).toBeCloseTo(1.25);
    expect(r?.max).toBeCloseTo(1.538, 3);
  });
});
