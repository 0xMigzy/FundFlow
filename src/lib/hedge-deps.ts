import "server-only";

import { getAddressLookupTableDecoder } from "@solana-program/address-lookup-table";
import { address, getAddressEncoder, getBase64Encoder, getProgramDerivedAddress, isAddress, type Address, type Blockhash } from "@solana/kit";
import { z } from "zod";

import type { Client } from "@libsql/client";

import { EFFICIENT_HEDGE_ENABLED } from "@/lib/efficient-hedge-config";
import type { EfficientHedgeDeps } from "@/lib/efficient-hedge";
import type { DirectDeps, HedgeDeps } from "@/lib/hedge";
import type { CloseDeps } from "@/lib/hedge-close";
import { loadHedges, migrateHedges } from "@/lib/hedge-records";
import { HEDGE_SLIPPAGE_BPS, inspectTransaction, type SimulationResult } from "@/lib/hedge-tx";
import type { HoldHedgeDeps } from "@/lib/hold-hedge";
import { fetchJupiterBuild, fetchJupiterPrices, JupiterBuildError } from "@/lib/jupiter";
import { median } from "@/lib/math";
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
 * Simulates an unsigned transaction (sigVerify off). The build replaces the
 * blockhash it just fetched; the check right before signing keeps it, so a
 * stale quote fails as expired instead of reaching the wallet.
 */
export async function simulateTransaction(transaction: string, { replaceRecentBlockhash }: { replaceRecentBlockhash: boolean }): Promise<SimulationResult> {
  const { value } = await rpcCall(
    "simulateTransaction",
    [transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash, commitment: "confirmed" }],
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
    async jupiterBuild({ inputMint, outputMint, amountUnits, taker, maxAccounts, destinationTokenAccount }) {
      try {
        return await fetchJupiterBuild({
          inputMint,
          outputMint,
          amountUnits,
          taker,
          maxAccounts,
          slippageBps: HEDGE_SLIPPAGE_BPS,
          destinationTokenAccount,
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
    simulate: (transaction) => simulateTransaction(transaction, { replaceRecentBlockhash: true }),
    now: () => Date.now(),
  };
}

const blockhashSchema = z.object({ value: z.object({ blockhash: z.string(), lastValidBlockHeight: z.number() }) });
const prioritizationSchema = z.array(z.object({ prioritizationFee: z.number() }));
/** getRecentPrioritizationFees takes at most 128 accounts. */
const MAX_FEE_ACCOUNTS = 128;

/** A fresh blockhash, and the median priority fee recently paid on the transaction's writable accounts. */
export function serverDirectDeps(): DirectDeps {
  return {
    async latestBlockhash() {
      const { value } = await rpcCall("getLatestBlockhash", [{ commitment: "confirmed" }], blockhashSchema);
      return { blockhash: value.blockhash as Blockhash, lastValidBlockHeight: BigInt(value.lastValidBlockHeight) };
    },
    async priorityFee(writableAccounts) {
      const fees = await rpcCall("getRecentPrioritizationFees", [writableAccounts.slice(0, MAX_FEE_ACCOUNTS)], prioritizationSchema);
      return Math.ceil(median(fees.map((f) => f.prioritizationFee)) ?? 0);
    },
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

const heldAccountsSchema = z.object({
  value: z.array(
    z.object({ account: z.object({ data: z.object({ parsed: z.object({ info: z.object({ tokenAmount: z.object({ amount: z.string(), uiAmountString: z.string() }) }) }) }) }) })
  ),
});

/** An efficient hedge's deps plus the wallet's own tokens and their price, for hedging what it already holds. */
export function serverHoldHedgeDeps(): HoldHedgeDeps {
  return {
    ...serverHedgeDeps(),
    ...serverEfficientHedgeDeps(),
    ...serverDirectDeps(),
    async heldToken(wallet, mint) {
      if (mint === SOL_MINT) {
        const { value } = await rpcCall("getBalance", [wallet, { commitment: "confirmed" }], z.object({ value: z.number() }));
        return { units: BigInt(value), uiPerUnit: 1e-9 };
      }
      // Every token account of the mint, SPL Token or Token-2022; the RPC's UI amount applies scaled amounts (xStocks).
      const { value } = await rpcCall("getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }], heldAccountsSchema);
      const amounts = value.map((a) => a.account.data.parsed.info.tokenAmount);
      const units = amounts.reduce((s, a) => s + BigInt(a.amount), BigInt(0));
      const ui = amounts.reduce((s, a) => s + Number(a.uiAmountString), 0);
      return { units, uiPerUnit: units > BigInt(0) ? ui / Number(units) : 0 };
    },
    async spotPriceUsd(mint) {
      return (await fetchJupiterPrices([mint]))[mint] ?? null;
    },
  };
}

/** Jupiter, Phoenix, Solana and FundFlow's hedge records for closing a hedge. */
export function serverCloseDeps(db: Client): CloseDeps {
  const base = serverHedgeDeps();
  return {
    lookupTable: base.lookupTable,
    jupiterBuild: base.jupiterBuild,
    missingAccounts: base.missingAccounts,
    simulate: base.simulate,
    now: base.now,
    ...serverDirectDeps(),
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
