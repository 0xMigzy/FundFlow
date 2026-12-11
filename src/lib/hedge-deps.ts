import "server-only";

import { getAddressLookupTableDecoder } from "@solana-program/address-lookup-table";
import { address, getAddressEncoder, getBase64Encoder, getProgramDerivedAddress, isAddress, type Address } from "@solana/kit";
import { z } from "zod";

import type { Client } from "@libsql/client";

import { getExitLiquidityUsd } from "@/lib/coingecko";
import { EFFICIENT_HEDGE_ENABLED } from "@/lib/efficient-hedge-config";
import type { EfficientHedgeDeps } from "@/lib/efficient-hedge";
import type { HedgeDeps } from "@/lib/hedge";
import type { CloseDeps } from "@/lib/hedge-close";
import { loadHedges, migrateHedges } from "@/lib/hedge-records";
import { HEDGE_SLIPPAGE_BPS, inspectTransaction, type SimulationResult } from "@/lib/hedge-tx";
import { fetchJupiterBuild, getJupiterDexLabels, JupiterBuildError } from "@/lib/jupiter";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import {
  fetchTraderActivated,
  fetchTraderSpotCollateral,
  fetchTraderState,
  phoenixCloseInstructions,
  phoenixEfficientCloseInstructions,
  phoenixHedgeInstructions,
  phoenixMarket,
  phoenixSpotDepositSink,
} from "@/lib/phoenix-sdk";
import { fetchPhoenixFunding, liveRateKey } from "@/lib/solana-funding";
import { fetchStakePoolRate } from "@/lib/stake-pool";
import { tokenUnits } from "@/lib/portfolio-data";
import { phoenixShort } from "@/lib/portfolio";
import { PlainError, rpcCall } from "@/lib/solana-rpc";
import { USDC_MINT } from "@/lib/wallet";

const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TABLE_TTL_MS = 10 * 60 * 1000;
const SOL_MINT = "So11111111111111111111111111111111111111112";

/** FundFlow's Phoenix lookup table from NEXT_PUBLIC_PHOENIX_LUT, or null when unset. */
export function lookupTableAddress(): Address | null {
  const value = process.env.NEXT_PUBLIC_PHOENIX_LUT?.trim();
  return value && isAddress(value) ? value : null;
}

const accountSchema = z.object({ value: z.object({ data: z.tuple([z.string(), z.literal("base64")]) }).nullable() });

/** A lookup table's authority and addresses, or null when the account doesn't exist. */
export async function fetchLookupTable(table: Address): Promise<{ authority: Address | null; addresses: Address[] } | null> {
  const { value } = await rpcCall("getAccountInfo", [table, { encoding: "base64", commitment: "confirmed" }], accountSchema);
  if (!value) return null;
  const decoded = getAddressLookupTableDecoder().decode(getBase64Encoder().encode(value.data[0]));
  return { authority: decoded.authority.__option === "Some" ? decoded.authority.value : null, addresses: [...decoded.addresses] };
}

let cachedTable: { at: number; value: { address: Address; addresses: Address[] } | null } | undefined;

async function lookupTable(): Promise<{ address: Address; addresses: Address[] } | null> {
  const table = lookupTableAddress();
  if (!table) return null;
  if (cachedTable && cachedTable.value?.address === table && Date.now() - cachedTable.at < TABLE_TTL_MS) return cachedTable.value;
  const loaded = await fetchLookupTable(table);
  const value = loaded ? { address: table, addresses: loaded.addresses } : null;
  cachedTable = { at: Date.now(), value };
  return value;
}

async function usdcAccount(owner: Address): Promise<Address> {
  const encode = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    seeds: [encode.encode(owner), encode.encode(TOKEN_PROGRAM), encode.encode(address(USDC_MINT))],
  });
  return ata;
}

const parsedAccountSchema = z.object({
  value: z
    .object({ data: z.object({ parsed: z.object({ info: z.record(z.string(), z.unknown()) }) }) })
    .nullable(),
});
const tokenAmountSchema = z.object({ tokenAmount: z.object({ amount: z.string() }) });
const mintSchema = z.object({ decimals: z.number().int().nonnegative() });
const simulationSchema = z.object({
  value: z.object({
    err: z.unknown(),
    logs: z.array(z.string()).nullable().optional(),
    unitsConsumed: z.number().nullable().optional(),
    loadedAccountsDataSize: z.number().nullable().optional(),
  }),
});

/**
 * Simulates an unsigned transaction: sigVerify off, the latest blockhash in
 * place of its own (the check right before signing asks isBlockhashValid
 * separately, so a stale quote still fails as expired).
 */
export async function simulateTransaction(transaction: string): Promise<SimulationResult> {
  const { value } = await rpcCall(
    "simulateTransaction",
    [transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
    simulationSchema
  );
  if (value.err != null) {
    const payer = inspectTransaction(transaction).payer;
    console.warn(
      `Simulation failed for ${payer.slice(0, 4)}…${payer.slice(-4)}: ${JSON.stringify(value.err)}\n` + (value.logs ?? []).slice(-8).join("\n")
    );
  }
  return {
    err: value.err ?? null,
    logs: value.logs ?? null,
    unitsConsumed: value.unitsConsumed ?? null,
    loadedAccountsDataSize: value.loadedAccountsDataSize ?? null,
  };
}

/** Whether a transaction built on `blockhash` can still land (confirmed commitment). */
export async function isBlockhashValid(blockhash: string): Promise<boolean> {
  const { value } = await rpcCall("isBlockhashValid", [blockhash, { commitment: "confirmed" }], z.object({ value: z.boolean() }));
  return value;
}

/** Jupiter's DEX label for a pool program, or null when Jupiter doesn't name it or its list can't be read. */
export async function jupiterDexLabel(programId: string): Promise<string | null> {
  try {
    return (await getJupiterDexLabels())[programId] ?? null;
  } catch (error) {
    console.error("Jupiter DEX labels unavailable:", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Jupiter DEX labels a build request may exclude from its routes. */
export const excludeDexesSchema = z.array(z.string().min(1).max(40)).max(8);

/** The simulation's error as one short code for logs: "ok", "custom:<code>", or Solana's error name. */
export function simulationCode(err: unknown): string {
  if (err == null) return "ok";
  if (typeof err === "string") return err;
  const instruction = z.object({ InstructionError: z.tuple([z.number(), z.unknown()]) }).safeParse(err);
  if (instruction.success) {
    const detail = instruction.data.InstructionError[1];
    const custom = z.object({ Custom: z.number() }).safeParse(detail);
    return custom.success ? `custom:${custom.data.Custom}` : typeof detail === "string" ? detail : "InstructionError";
  }
  return typeof err === "object" ? (Object.keys(err)[0] ?? "error") : "error";
}

/**
 * One build's `hedge.build` log line (server console only). `wrap` watches the
 * build's deps: the last Jupiter route size and excluded DEXes it asked for
 * and what its last simulation returned. The limits come from the built
 * transaction. No wallet, amount, key or environment value is logged.
 */
export function buildLog() {
  let maxAccounts: number | null = null;
  let excludeDexes: readonly string[] = [];
  let simulation: string | null = null;
  return {
    wrap<D extends Pick<HedgeDeps, "jupiterBuild" | "simulate">>(deps: D): D {
      return {
        ...deps,
        jupiterBuild: (input: Parameters<HedgeDeps["jupiterBuild"]>[0]) => {
          maxAccounts = input.maxAccounts;
          excludeDexes = input.excludeDexes;
          return deps.jupiterBuild(input);
        },
        simulate: async (transaction: string) => {
          const result = await deps.simulate(transaction);
          simulation = simulationCode(result.err);
          return result;
        },
      };
    },
    write(flow: string, result: { ok: true; transaction: string } | { ok: false; kind: string; reason?: string }) {
      const tx = result.ok ? inspectTransaction(result.transaction) : null;
      console.info(
        JSON.stringify({
          event: "hedge.build",
          flow,
          ok: result.ok,
          kind: result.ok ? undefined : result.kind,
          reason: result.ok ? undefined : result.reason,
          bytes: tx?.bytes ?? null,
          accounts: tx?.accounts ?? null,
          cuLimit: tx?.computeUnitLimit ?? null,
          cuPriceMicroLamports: tx?.computeUnitPriceMicroLamports ?? null,
          loadedDataLimit: tx?.loadedAccountsDataLimit ?? null,
          maxAccounts,
          simulation: simulation ?? "notRun",
          excludeDexes,
        })
      );
    },
  };
}

/** Jupiter, Phoenix and Solana for the hedge route. Failures a person can act on come out as PlainError. */
export function serverHedgeDeps(): HedgeDeps {
  return {
    lookupTable,
    traderActivated: fetchTraderActivated,
    market: phoenixMarket,
    async balances(wallet) {
      const [balance, usdc] = await Promise.all([
        rpcCall("getBalance", [wallet, { commitment: "confirmed" }], z.object({ value: z.number() })),
        rpcCall("getAccountInfo", [await usdcAccount(wallet), { encoding: "jsonParsed", commitment: "confirmed" }], parsedAccountSchema),
      ]);
      const usdcUnits = usdc.value ? BigInt(tokenAmountSchema.parse(usdc.value.data.parsed.info).tokenAmount.amount) : 0n;
      return { lamports: balance.value, usdcUnits };
    },
    async spotDecimals(mint) {
      const { value } = await rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], parsedAccountSchema);
      if (!value) throw new PlainError("The spot token's mint wasn't found on Solana.");
      return mintSchema.parse(value.data.parsed.info).decimals;
    },
    async jupiterBuild({ inputMint, outputMint, amountUnits, taker, maxAccounts, destinationTokenAccount, excludeDexes }) {
      try {
        return await fetchJupiterBuild({
          inputMint,
          outputMint,
          amountUnits,
          taker,
          maxAccounts,
          slippageBps: HEDGE_SLIPPAGE_BPS,
          destinationTokenAccount,
          excludeDexes,
        });
      } catch (error) {
        if (error instanceof JupiterBuildError && error.status === 400) {
          throw new PlainError("Jupiter has no route to buy this token right now.");
        }
        if (error instanceof JupiterBuildError && error.status === 429) {
          throw new PlainError("Jupiter is busy. Try again in a moment.");
        }
        throw error;
      }
    },
    dexLabel: jupiterDexLabel,
    phoenixInstructions: phoenixHedgeInstructions,
    async missingAccounts(addresses) {
      if (addresses.length === 0) return [];
      const { value } = await rpcCall(
        "getMultipleAccounts",
        [addresses, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }],
        z.object({ value: z.array(z.unknown().nullable()) })
      );
      return addresses.filter((_, i) => value[i] === null);
    },
    simulate: simulateTransaction,
    fundingRate: async (symbol) => (await fetchPhoenixFunding())[liveRateKey(symbol)] ?? null,
    exitLiquidityUsd: (mint) =>
      getExitLiquidityUsd(mint).catch((error: unknown) => {
        console.error("Exit liquidity re-check unavailable:", error instanceof Error ? error.message : error);
        return null;
      }),
    now: () => Date.now(),
  };
}

/** Everything an efficient hedge reads: the standard hedge's deps plus Phoenix's collateral registry, the trader's margin tokens and the stake pool. */
export function serverEfficientHedgeDeps(): EfficientHedgeDeps {
  return {
    ...serverHedgeDeps(),
    enabled: EFFICIENT_HEDGE_ENABLED,
    market: phoenixMarket,
    collateralAssets: fetchCollateralAssets,
    stakePoolRate: fetchStakePoolRate,
    traderCollateral: fetchTraderSpotCollateral,
    depositSink: phoenixSpotDepositSink,
  };
}

/** Jupiter, Phoenix, Solana and FundFlow's hedge records for closing a hedge. */
export function serverCloseDeps(db: Client): CloseDeps {
  const base = serverHedgeDeps();
  return {
    lookupTable: base.lookupTable,
    jupiterBuild: base.jupiterBuild,
    dexLabel: base.dexLabel,
    missingAccounts: base.missingAccounts,
    simulate: base.simulate,
    now: base.now,
    market: phoenixMarket,
    phoenixCloseInstructions,
    phoenixEfficientCloseInstructions,
    collateralAssets: fetchCollateralAssets,
    traderCollateral: fetchTraderSpotCollateral,
    async openHedges(wallet, symbol) {
      await migrateHedges(db);
      return (await loadHedges(db, wallet)).open.filter((h) => h.symbol === symbol);
    },
    async position(wallet, symbol) {
      const [state, market] = await Promise.all([fetchTraderState(wallet), phoenixMarket(symbol)]);
      const short = phoenixShort(state, symbol, market.lotDecimals);
      return short && { size: short.size, entryUsd: short.entryUsd, fundingUsd: short.fundingUsd };
    },
    async balances(wallet, mint) {
      const { value: lamports } = await rpcCall("getBalance", [wallet, { commitment: "confirmed" }], z.object({ value: z.number() }));
      return { lamports, spotUnits: mint === SOL_MINT ? BigInt(lamports) : await tokenUnits(wallet, mint) };
    },
  };
}
