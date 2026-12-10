import { PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import hsolPool from "./__fixtures__/hsol-stake-pool.json";
import { STAKE_POOLS } from "./efficient-option";
import { stakePoolRate } from "./stake-pool";

describe("stakePoolRate", () => {
  it("divides total lamports by pool tokens (Jito's pool on 10 Dec 2026: 1.315969)", () => {
    const data = new Uint8Array(611);
    const view = new DataView(data.buffer);
    view.setBigUint64(258, BigInt("10036332802207843"), true);
    view.setBigUint64(266, BigInt("7626572730989686"), true);
    expect(stakePoolRate(data)).toBeCloseTo(1.315969, 6);
  });

  it("reads hSOL's pool (Sanctum's SPL stake pool fork, same layout): pool mint hSOL, about 1.2 SOL each", () => {
    // getAccountInfo of hSOL's pool on 10 Dec 2026; its pool token supply matched hSOL's mint supply.
    const data = Buffer.from(hsolPool.data[0], "base64");
    expect(STAKE_POOLS.hSOL).toBe(hsolPool.pool);
    expect(new PublicKey(data.subarray(162, 194)).toBase58()).toBe("he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A");
    expect(data.readBigUInt64LE(266)).toBe(BigInt("445994479750165"));
    expect(stakePoolRate(data)).toBeCloseTo(535_329_030_949_190 / 445_994_479_750_165, 12);
  });

  it("refuses an empty pool", () => {
    expect(() => stakePoolRate(new Uint8Array(611))).toThrow();
  });
});
