import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { stakePoolRate } from "./stake-pool";

describe("stakePoolRate", () => {
  it("divides total lamports by pool tokens (Jito's pool on 10 Dec 2026: 1.315969)", () => {
    const data = new Uint8Array(611);
    const view = new DataView(data.buffer);
    view.setBigUint64(258, BigInt("10036332802207843"), true);
    view.setBigUint64(266, BigInt("7626572730989686"), true);
    expect(stakePoolRate(data)).toBeCloseTo(1.315969, 6);
  });

  it("refuses an empty pool", () => {
    expect(() => stakePoolRate(new Uint8Array(611))).toThrow();
  });
});
