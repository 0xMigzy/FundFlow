// Liquid staking tokens' exchange rate to SOL, from their SPL stake pool
// account: total_lamports ÷ pool_token_supply (u64s at bytes 258 and 266 of
// the stake pool layout). It moves once an epoch as rewards land; it is the
// hedge ratio of an efficient hedge (short SOL = LST × rate) and the peg the
// margin-token check compares the market price with.
// https://github.com/solana-program/stake-pool/blob/main/program/src/state.rs
import "server-only";

import { z } from "zod";

import { rpcCall } from "@/lib/solana-rpc";

/** SPL stake pool account per liquid staking token FundFlow can use as margin. */
export const STAKE_POOLS: Record<string, string> = {
  JitoSOL: "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb",
};

const TOTAL_LAMPORTS_OFFSET = 258;
const POOL_TOKEN_SUPPLY_OFFSET = 266;

/** SOL per pool token from a stake pool account's raw data. */
export function stakePoolRate(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const lamports = view.getBigUint64(TOTAL_LAMPORTS_OFFSET, true);
  const supply = view.getBigUint64(POOL_TOKEN_SUPPLY_OFFSET, true);
  if (supply === BigInt(0)) throw new Error("Stake pool has no tokens");
  return Number(lamports) / Number(supply);
}

const accountSchema = z.object({ value: z.object({ data: z.tuple([z.string(), z.literal("base64")]) }).nullable() });

/** The LST's current exchange rate to SOL, read from its stake pool. */
export async function fetchStakePoolRate(symbol: string): Promise<number> {
  const pool = STAKE_POOLS[symbol];
  if (!pool) throw new Error(`No stake pool for ${symbol}`);
  const { value } = await rpcCall("getAccountInfo", [pool, { encoding: "base64", commitment: "confirmed" }], accountSchema);
  if (!value) throw new Error(`Stake pool ${pool} not found`);
  return stakePoolRate(Buffer.from(value.data[0], "base64"));
}
