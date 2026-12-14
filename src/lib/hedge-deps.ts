import "server-only";

import { getAddressLookupTableDecoder } from "@solana-program/address-lookup-table";
import { address, getAddressEncoder, getBase64Encoder, getProgramDerivedAddress, isAddress, type Address, type Blockhash } from "@solana/kit";
import { z } from "zod";

import type { Client } from "@libsql/client";

import { getExitLiquidityUsd } from "@/lib/coingecko";
import { getDb } from "@/lib/db";
import type { HedgeDeps, HedgeFailure, HedgeStep, MarketHedges } from "@/lib/hedge";
import { loadHedges, migrateHedges, type HedgeOpen } from "@/lib/hedge-records";
import { HEDGE_SLIPPAGE_BPS, inspectTransaction, type SimulationResult } from "@/lib/hedge-tx";
import { fetchJupiterBuild, getJupiterDexLabels, JupiterBuildError } from "@/lib/jupiter";
import { computeUnitPriceFromRecent, MAX_HEDGE_LEVERAGE } from "@/lib/math";
import {
  fetchTraderActivated,
  fetchTraderState,
  phoenixCloseInstructions,
  phoenixMarket,
  phoenixShortInstructions,
  phoenixWithdrawInstructions,
} from "@/lib/phoenix-sdk";
import { idleMarginUnits, phoenixShort } from "@/lib/portfolio";
import { tokenUnits } from "@/lib/portfolio-data";
import { HEDGE_RATE_LIMIT } from "@/lib/rate-limit";
import { routeRateLimiter } from "@/lib/route-rate-limit";
import { fetchPhoenixFunding, liveRateKey } from "@/lib/solana-funding";
import { PlainError, rpcCall } from "@/lib/solana-rpc";
import { USDC_MINT } from "@/lib/wallet";

const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TABLE_TTL_MS = 10 * 60 * 1000;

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
const latestBlockhashSchema = z.object({ value: z.object({ blockhash: z.string(), lastValidBlockHeight: z.number() }) });
const prioritizationFeesSchema = z.array(z.object({ prioritizationFee: z.number() }));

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

/** A wallet address in a request body. */
export const walletSchema = z
  .string()
  .refine(isAddress)
  .transform((wallet) => address(wallet));

/** A hedge's leverage: 1×, 2× or 3× (MAX_HEDGE_LEVERAGE). */
export const leverageSchema = z.number().int().min(1).max(MAX_HEDGE_LEVERAGE);

/** What a transaction does, as requests and logs name it: open a hedge, close one, or withdraw idle margin. */
export const stepSchema = z.enum(["open", "close", "withdraw"]);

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

/** What a builder returns: its transaction with a quote, or a refusal. */
type StepOutcome = { ok: true; transaction: string; quote: object } | HedgeFailure;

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
    write(step: HedgeStep, result: StepOutcome | { ok: false; kind: string; reason?: string }) {
      const tx = result.ok ? inspectTransaction(result.transaction) : null;
      console.info(
        JSON.stringify({
          event: "hedge.build",
          step,
          ok: result.ok,
          kind: result.ok ? undefined : result.kind,
          reason: result.ok ? undefined : result.reason,
          route: result.ok && "route" in result.quote ? result.quote.route : undefined,
          signatures: tx?.signers ?? null,
          bytes: tx?.bytes ?? null,
          accounts: tx?.accounts ?? null,
          staticAccounts: tx?.staticAccounts ?? null,
          lookupAccounts: tx?.lookupAccounts ?? null,
          unitsConsumed: result.ok && "unitsConsumed" in result.quote ? result.quote.unitsConsumed : undefined,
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

/**
 * Jupiter, Phoenix, Solana and FundFlow's hedge records for building a transaction.
 * Failures a person can act on come out as PlainError. Records are read once
 * per deps (one request).
 */
export function serverHedgeDeps(db: Client): HedgeDeps {
  let records: Promise<Record<"open" | "spotOnly" | "closing", HedgeOpen[]>> | undefined;
  const walletHedges = (wallet: Address) => {
    records ??= migrateHedges(db).then(() => loadHedges(db, wallet));
    return records;
  };
  return {
    lookupTable,
    traderActivated: fetchTraderActivated,
    market: (symbol) => phoenixMarket(symbol, { fresh: true }),
    async walletBalances(wallet) {
      const [balance, usdc] = await Promise.all([
        rpcCall("getBalance", [wallet, { commitment: "confirmed" }], z.object({ value: z.number() })),
        rpcCall("getAccountInfo", [await usdcAccount(wallet), { encoding: "jsonParsed", commitment: "confirmed" }], parsedAccountSchema),
      ]);
      const usdcUnits = usdc.value ? BigInt(tokenAmountSchema.parse(usdc.value.data.parsed.info).tokenAmount.amount) : 0n;
      return { lamports: balance.value, usdcUnits };
    },
    tokenUnits,
    async spotDecimals(mint) {
      const { value } = await rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], parsedAccountSchema);
      if (!value) throw new PlainError("The spot token's mint wasn't found on Solana.");
      return mintSchema.parse(value.data.parsed.info).decimals;
    },
    async hedges(wallet, symbol): Promise<MarketHedges> {
      const { open, spotOnly, closing } = await walletHedges(wallet);
      const market = symbol.toUpperCase();
      const mine = <H extends { symbol: string }>(list: readonly H[]) => list.filter((h) => h.symbol === market);
      return { open: mine(open), spotOnly: mine(spotOnly).sort((a, b) => a.openedAt - b.openedAt), closing: mine(closing) };
    },
    async idleMarginUnits(wallet) {
      // Every market's open hedges reserve their margin.
      const [state, { open }] = await Promise.all([fetchTraderState(wallet), walletHedges(wallet)]);
      return idleMarginUnits(state, open);
    },
    async position(wallet, symbol) {
      const [state, market] = await Promise.all([fetchTraderState(wallet), phoenixMarket(symbol)]);
      const short = phoenixShort(state, symbol, market.lotDecimals);
      return short && { size: short.size, entryUsd: short.entryUsd, fundingUsd: short.fundingUsd };
    },
    async jupiterBuild({ inputMint, outputMint, amountUnits, taker, maxAccounts, excludeDexes }) {
      try {
        return await fetchJupiterBuild({ inputMint, outputMint, amountUnits, taker, maxAccounts, slippageBps: HEDGE_SLIPPAGE_BPS, excludeDexes });
      } catch (error) {
        if (error instanceof JupiterBuildError && error.status === 400) throw new PlainError("Jupiter has no route for this swap right now.");
        if (error instanceof JupiterBuildError && error.status === 429) throw new PlainError("Jupiter is busy. Try again in a moment.");
        throw error;
      }
    },
    dexLabel: jupiterDexLabel,
    phoenixShortInstructions,
    phoenixBuyBackInstructions: phoenixCloseInstructions,
    phoenixWithdrawInstructions,
    async latestBlockhash() {
      const { value } = await rpcCall("getLatestBlockhash", [{ commitment: "confirmed" }], latestBlockhashSchema);
      return { blockhash: value.blockhash as Blockhash, lastValidBlockHeight: BigInt(value.lastValidBlockHeight) };
    },
    async computeUnitPrice(accounts) {
      const fees = await rpcCall("getRecentPrioritizationFees", [accounts], prioritizationFeesSchema);
      return computeUnitPriceFromRecent(fees.map((f) => f.prioritizationFee));
    },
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

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * A build route's POST handler: per-client rate limit (HEDGE_RATE_LIMIT, one count
 * per step), the body checked against `body` (400 with `usage` otherwise),
 * FundFlow's records required (503), then `build` with the server's deps,
 * logged as one `hedge.build` line. A PlainError is the step's plain refusal
 * (kind "unavailable"); anything else is a 502. Never cached.
 */
export function hedgeStepRoute<T>(input: { step: HedgeStep; body: z.ZodType<T>; usage: string; build(body: T, deps: HedgeDeps): Promise<StepOutcome> }) {
  const rateLimit = routeRateLimiter(HEDGE_RATE_LIMIT, `hedge-${input.step}`);
  return async function POST(request: Request): Promise<Response> {
    const limit = await rateLimit(request.headers);
    if (!limit.allowed) {
      return Response.json(
        { error: "Too many requests" },
        { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds), "cache-control": "no-store" } }
      );
    }
    const parsed = input.body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: `Expected ${input.usage}` }, 400);
    const db = getDb();
    if (!db) return json({ ok: false, kind: "unavailable", message: "FundFlow's records aren't configured." }, 503);
    const log = buildLog();
    try {
      const result = await input.build(parsed.data, log.wrap(serverHedgeDeps(db)));
      log.write(input.step, result);
      return json(result);
    } catch (error) {
      log.write(input.step, { ok: false, kind: "unavailable" });
      if (error instanceof PlainError) return json({ ok: false, kind: "unavailable", message: error.message });
      console.error(`Hedge ${input.step} build failed:`, error instanceof Error ? error.message : error);
      return json({ ok: false, kind: "unavailable", message: "Couldn't build the transaction right now. Try again in a moment." }, 502);
    }
  };
}
