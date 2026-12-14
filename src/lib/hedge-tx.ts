// A hedge's transaction: Jupiter's swap instructions and the Phoenix SDK's
// instructions compiled as ONE v0 transaction with lookup tables and an
// explicit compute budget, so both legs land together or not at all (opening:
// swap, then deposit + short; closing: buy-back + withdrawal, then the swap).
// A withdrawal of idle margin is Phoenix alone. Pure: no network, so it runs
// the same in tests and the routes. Research and limits: docs/research/atomic-hedges.md.
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionEncoder,
  isAddress,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { decodeProgramError } from "@ellipsis-labs/rise";
import { z } from "zod";

import { formatInteger, MAX_TRANSACTION_BYTES } from "@/lib/math";

/** Accounts one transaction may lock. */
export const MAX_TRANSACTION_ACCOUNTS = 64;
/** Price the swap and the short may slip before the transaction fails: 1%. */
export const HEDGE_SLIPPAGE_BPS = 100;

const COMPUTE_BUDGET = address("ComputeBudget111111111111111111111111111111");
const ASSOCIATED_TOKEN = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const PHOENIX_PROGRAM = address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
/** Programs a failing swap passes through that aren't the pool itself: Jupiter, the token programs, compute budget, System and Phoenix. */
const NOT_A_POOL = new Set<string>([
  JUPITER_PROGRAM,
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  ASSOCIATED_TOKEN,
  COMPUTE_BUDGET,
  "11111111111111111111111111111111",
  PHOENIX_PROGRAM,
]);

// ---------------------------------------------------------------------------
// Jupiter Swap V2 /build (https://developers.jup.ag/docs/api-reference/swap/build.md)

const apiInstructionSchema = z.object({
  programId: z.string(),
  accounts: z.array(z.object({ pubkey: z.string(), isSigner: z.boolean(), isWritable: z.boolean() })),
  data: z.string(),
});
type ApiInstruction = z.infer<typeof apiInstructionSchema>;

const buildSchema = z.object({
  inAmount: z.string(),
  outAmount: z.string(),
  otherAmountThreshold: z.string(),
  priceImpactPct: z.string(),
  computeBudgetInstructions: z.array(apiInstructionSchema),
  setupInstructions: z.array(apiInstructionSchema),
  swapInstruction: apiInstructionSchema,
  cleanupInstruction: apiInstructionSchema.nullable(),
  otherInstructions: z.array(apiInstructionSchema),
  addressesByLookupTableAddress: z.record(z.string(), z.array(z.string())).nullable(),
  blockhashWithMetadata: z.object({ blockhash: z.array(z.number()), lastValidBlockHeight: z.number() }),
  /** The pools the route goes through, in order; each step's swapInfo names its mints. */
  routePlan: z
    .array(z.object({ swapInfo: z.object({ inputMint: z.string(), outputMint: z.string() }) }))
    .nullish(),
});

export type JupiterBuild = {
  inAmount: bigint;
  outAmount: bigint;
  /** Fewest tokens the swap may return after slippage. */
  minOutAmount: bigint;
  priceImpactPct: number;
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint };
  raw: z.infer<typeof buildSchema>;
};

export function parseJupiterBuild(json: unknown): JupiterBuild {
  const raw = buildSchema.parse(json);
  return {
    inAmount: BigInt(raw.inAmount),
    outAmount: BigInt(raw.outAmount),
    minOutAmount: BigInt(raw.otherAmountThreshold),
    priceImpactPct: Number(raw.priceImpactPct),
    blockhash: {
      blockhash: getBase58Decoder().decode(Uint8Array.from(raw.blockhashWithMetadata.blockhash)) as Blockhash,
      lastValidBlockHeight: BigInt(raw.blockhashWithMetadata.lastValidBlockHeight),
    },
    raw,
  };
}

/**
 * Whether Jupiter's route swaps `inputMint` straight into `outputMint`: every
 * step of its routePlan (one pool, or the size split across pools) goes from
 * the one to the other, with no token in between. A response without a
 * routePlan can't be checked, so it isn't direct.
 */
export function isDirectRoute({ raw }: JupiterBuild, inputMint: string, outputMint: string): boolean {
  const plan = raw.routePlan ?? [];
  return plan.length > 0 && plan.every((step) => step.swapInfo.inputMint === inputMint && step.swapInfo.outputMint === outputMint);
}

function fromApi(ix: ApiInstruction): Instruction {
  return {
    programAddress: address(ix.programId),
    accounts: ix.accounts.map((a) => ({
      address: address(a.pubkey),
      role: a.isSigner
        ? a.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : a.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data: Uint8Array.from(Buffer.from(ix.data, "base64")),
  };
}

/** Setup, swap, cleanup and other instructions; the compute budget is set once for the whole step. */
export function jupiterSwapInstructions({ raw }: JupiterBuild): Instruction[] {
  return [
    ...raw.setupInstructions,
    raw.swapInstruction,
    ...(raw.cleanupInstruction ? [raw.cleanupInstruction] : []),
    ...raw.otherInstructions,
  ].map(fromApi);
}

/** Jupiter's suggested priority fee, in micro-lamports per compute unit (its SetComputeUnitPrice). */
export function computeUnitPriceOf({ raw }: JupiterBuild): number {
  for (const ix of raw.computeBudgetInstructions) {
    const data = Buffer.from(ix.data, "base64");
    if (ix.programId === COMPUTE_BUDGET && data[0] === 3 && data.length >= 9) return Number(data.readBigUInt64LE(1));
  }
  return 0;
}

export function jupiterLookupTables({ raw }: JupiterBuild): Record<Address, Address[]> {
  return Object.fromEntries(
    Object.entries(raw.addressesByLookupTableAddress ?? {}).map(([table, addresses]) => [address(table), addresses.map((a) => address(a))])
  );
}

// ---------------------------------------------------------------------------
// Instructions as JSON (recorded fixtures)

export type InstructionJson = { programAddress: string; accounts: { address: string; role: number }[]; data: string };

export function instructionFromJson(ix: InstructionJson): Instruction {
  return {
    programAddress: address(ix.programAddress),
    accounts: ix.accounts.map((a) => ({ address: address(a.address), role: a.role as AccountRole })),
    data: Uint8Array.from(Buffer.from(ix.data, "base64")),
  };
}

// ---------------------------------------------------------------------------
// Assembly

/** SetComputeUnitLimit, SetComputeUnitPrice, SetLoadedAccountsDataSizeLimit: every resource limit explicit, so wallets can simulate exactly what runs. */
function computeBudget(limit: number, microLamports: number, loadedAccountsDataLimit: number): Instruction[] {
  const setLimit = new Uint8Array(5);
  setLimit[0] = 2;
  new DataView(setLimit.buffer).setUint32(1, limit, true);
  const setPrice = new Uint8Array(9);
  setPrice[0] = 3;
  new DataView(setPrice.buffer).setBigUint64(1, BigInt(microLamports), true);
  const setLoaded = new Uint8Array(5);
  setLoaded[0] = 4;
  new DataView(setLoaded.buffer).setUint32(1, loadedAccountsDataLimit, true);
  return [
    { programAddress: COMPUTE_BUDGET, accounts: [], data: setLimit },
    { programAddress: COMPUTE_BUDGET, accounts: [], data: setPrice },
    { programAddress: COMPUTE_BUDGET, accounts: [], data: setLoaded },
  ];
}

/** Which part of the hedge each instruction belongs to, in transaction order: a step has compute plus spot (Jupiter) or short (Phoenix). */
export type Leg = "compute" | "spot" | "short";

export type AssembledHedge =
  | {
      ok: true;
      transaction: string;
      bytes: number;
      /** Every account the transaction locks: static plus loaded from lookup tables. */
      accounts: number;
      /** Accounts written inline in the message (the wallet included). */
      staticAccounts: number;
      /** Accounts loaded from address lookup tables. */
      lookupAccounts: number;
      legs: Leg[];
    }
  | { ok: false; message: string; accounts: number; bytes: number | null };

/**
 * Compiles the compute budget, the Jupiter swap instructions (`swap`) and the
 * Phoenix instructions (`phoenix`) into one unsigned v0 transaction (base64,
 * with an empty signature for the wallet), or says why it can't go to the
 * wallet: over 64 locked accounts, over 1,232 bytes, or a signer besides the
 * wallet. The swap runs first unless `phoenixFirst` (closing: buy back, then sell).
 */
export function assembleHedge(input: {
  payer: Address;
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint };
  swap: Instruction[];
  phoenix: Instruction[];
  phoenixFirst?: boolean;
  computeUnitLimit: number;
  computeUnitPrice: number;
  loadedAccountsDataLimit: number;
  lookupTables: Record<Address, Address[]>;
}): AssembledHedge {
  const spot = input.swap.map((ix) => ({ ix, leg: "spot" as Leg }));
  const short = input.phoenix.map((ix) => ({ ix, leg: "short" as Leg }));
  const ordered = input.phoenixFirst ? [...short, ...spot] : [...spot, ...short];
  const instructions = [...computeBudget(input.computeUnitLimit, input.computeUnitPrice, input.loadedAccountsDataLimit), ...ordered.map((o) => o.ix)];
  const legs: Leg[] = ["compute", "compute", "compute", ...ordered.map((o) => o.leg)];
  const message = compressTransactionMessageUsingAddressLookupTables(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(input.payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(input.blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m)
    ),
    input.lookupTables
  );
  // Every account the transaction locks, whether inline or loaded from a table.
  const accounts = new Set<Address>([input.payer]);
  for (const ix of instructions) {
    accounts.add(ix.programAddress);
    for (const a of ix.accounts ?? []) accounts.add(a.address);
  }
  // kit itself refuses to compile past 64 accounts.
  const tooMany = sizeProblem({ bytes: 0, accounts: accounts.size });
  if (tooMany) return { ok: false, message: tooMany, accounts: accounts.size, bytes: null };

  const transaction = compileTransaction(message);
  // Wallets can't simulate a transaction that waits on someone else's signature.
  if (Object.keys(transaction.signatures).length !== 1) {
    return { ok: false, message: "This transaction needs a signature besides your wallet's, so FundFlow won't send it.", accounts: accounts.size, bytes: null };
  }
  const bytes = getTransactionEncoder().encode(transaction).length;
  const tooBig = sizeProblem({ bytes, accounts: accounts.size });
  if (tooBig) return { ok: false, message: tooBig, accounts: accounts.size, bytes };
  const compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
  const lookupAccounts =
    compiled.version === 0 ? (compiled.addressTableLookups ?? []).reduce((n, l) => n + l.writableIndexes.length + l.readonlyIndexes.length, 0) : 0;
  return {
    ok: true,
    transaction: getBase64EncodedWireTransaction(transaction),
    bytes,
    accounts: accounts.size,
    staticAccounts: compiled.staticAccounts.length,
    lookupAccounts,
    legs,
  };
}

export type InspectedTransaction = {
  payer: Address;
  signers: number;
  instructions: number;
  /** The blockhash the transaction was built on. */
  blockhash: string;
  bytes: number;
  /** Accounts it locks: inline plus loaded from lookup tables. */
  accounts: number;
  /** Accounts written inline in the message. */
  staticAccounts: number;
  /** Accounts loaded from address lookup tables. */
  lookupAccounts: number;
  /** Its compute budget instructions' values, null when one is absent. */
  computeUnitLimit: number | null;
  computeUnitPriceMicroLamports: number | null;
  loadedAccountsDataLimit: number | null;
};

/** The fee payer, signers, instructions, blockhash, size and compute limits of a built transaction, read from its bytes. */
export function inspectTransaction(transactionBase64: string): InspectedTransaction {
  const wire = getBase64Encoder().encode(transactionBase64);
  const decoded = getTransactionDecoder().decode(wire);
  const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
  if (message.version !== 0) throw new Error("FundFlow only builds v0 transactions.");
  const budget: { 2?: number; 3?: number; 4?: number } = {};
  for (const ix of message.instructions) {
    const data = ix.data;
    if (message.staticAccounts[ix.programAddressIndex] !== COMPUTE_BUDGET || !data || data.length < 5) continue;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    // SetComputeUnitLimit (2) and SetLoadedAccountsDataSizeLimit (4): u32; SetComputeUnitPrice (3): u64.
    if (data[0] === 2 || data[0] === 4) budget[data[0]] = view.getUint32(1, true);
    if (data[0] === 3 && data.length >= 9) budget[3] = Number(view.getBigUint64(1, true));
  }
  const lookups = message.addressTableLookups ?? [];
  const lookupAccounts = lookups.reduce((n, l) => n + l.writableIndexes.length + l.readonlyIndexes.length, 0);
  return {
    payer: message.staticAccounts[0],
    signers: message.header.numSignerAccounts,
    instructions: message.instructions.length,
    blockhash: message.lifetimeToken,
    bytes: wire.length,
    accounts: message.staticAccounts.length + lookupAccounts,
    staticAccounts: message.staticAccounts.length,
    lookupAccounts,
    computeUnitLimit: budget[2] ?? null,
    computeUnitPriceMicroLamports: budget[3] ?? null,
    loadedAccountsDataLimit: budget[4] ?? null,
  };
}

/** Why Solana would refuse the transaction before running it, or null. */
export function sizeProblem({ bytes, accounts }: { bytes: number; accounts: number }): string | null {
  if (accounts > MAX_TRANSACTION_ACCOUNTS) {
    return `The swap route needs too many accounts for a Solana transaction (${formatInteger(accounts)} of ${formatInteger(MAX_TRANSACTION_ACCOUNTS)}).`;
  }
  if (bytes > MAX_TRANSACTION_BYTES) {
    return `The transaction is too large for Solana (${formatInteger(bytes)} of ${formatInteger(MAX_TRANSACTION_BYTES)} bytes).`;
  }
  return null;
}

/** Token accounts the instructions create if they don't exist yet (Associated Token Create and CreateIdempotent). */
export function ataCreations(instructions: readonly Instruction[]): Address[] {
  const created = new Set<Address>();
  for (const ix of instructions) {
    const kind = ix.data?.[0] ?? 0;
    const account = ix.accounts?.[1]?.address;
    if (ix.programAddress === ASSOCIATED_TOKEN && (kind === 0 || kind === 1) && account) created.add(account);
  }
  return [...created];
}

// ---------------------------------------------------------------------------
// Simulation

export type SimulationResult = {
  err: unknown;
  logs: string[] | null;
  unitsConsumed: number | null;
  /** Bytes of account data the transaction loaded; RPCs before Agave 2.1 don't report it. */
  loadedAccountsDataSize?: number | null;
};

/**
 * Why a simulation failed, for the client to act on: `priceMoved` (re-quote),
 * `routeFailed` (a pool inside the swap failed: build again without its DEX),
 * `positionChanged` (a close no longer matches the Phoenix position), `funds`,
 * `expired` (the blockhash is gone) or `other`.
 */
export type SimulationReason = "priceMoved" | "routeFailed" | "positionChanged" | "funds" | "expired" | "other";

export type SimulationVerdict =
  | { ok: true; unitsConsumed: number; loadedAccountsDataSize: number | null }
  | {
      ok: false;
      expired: boolean;
      message: string;
      reason: SimulationReason;
      /** routeFailed: the pool program that failed inside the swap. */
      failedProgram?: Address;
    };

/** First words of a failure's message, by reason. */
export const SIMULATION_HEADLINES = {
  priceMoved: "Price moved, refresh the quote.",
  routeFailed: "Pool route failed, trying another route.",
  positionChanged: "Position changed on Phoenix.",
} as const;

// Phoenix program errors, by the Rise SDK's decoded names (decodeProgramError).
// OrderIocMinimumNotMet (0x6002) is the short or buy-back not filling completely
// within its 1% price limit; OrderPriceOutsideAllowedBand (0x6006) and
// OrderOutsideExecutionPriceBand (0x600d) are the mark moving past the band.
const PHOENIX_PRICE_MOVED: Record<number, string> = {
  0x6002: "Phoenix can't fill the whole order within 1% of the mark price right now.",
  0x6006: "The price moved outside Phoenix's allowed band.",
  0x600d: "The price moved outside Phoenix's allowed band.",
};
// Closing only: the reduce-only buy-back or a withdrawal no longer matches the position.
// TraderNoPosition (0x4003); MarginInvalidPartialPositionSize (0x5003),
// OrderReduceOnlyViolation (0x6004) and OrderReduceOnlyIncreaseExposure (0x600c):
// the buy-back is larger than, or opposite to, the short now; MarginInsufficientCollateral
// (0x5004, USDC) and CollateralInsufficient (0x9001, margin token): the withdrawal is
// more than Phoenix holds for the trader now.
const PHOENIX_POSITION_CHANGED: Record<number, string> = {
  0x4003: "Phoenix shows no short to buy back.",
  0x5003: "The buy-back no longer matches your short.",
  0x6004: "The buy-back no longer matches your short.",
  0x600c: "The buy-back no longer matches your short.",
  0x5004: "Phoenix no longer holds what this close withdraws.",
  0x9001: "Phoenix no longer holds what this close withdraws.",
};
const PHOENIX_ERRORS: Record<number, string> = {
  0x4001: "Phoenix hasn't activated this wallet for trading yet.",
  0x5001: "Phoenix says the deposit isn't enough margin for this short.",
  0x2101: "This Phoenix market isn't taking new positions right now.",
  0x6005: "This Phoenix market has reached its open interest cap.",
  0x3001: "Phoenix's mark price for this market is stale right now. Try again shortly.",
};
// Jupiter aggregator errors (https://dev.jup.ag/docs/swap/common-errors): 6001
// SlippageToleranceExceeded, 6017 ExactOutAmountNotMatched, 6024 InsufficientFunds.
const JUPITER_PRICE_MOVED: Record<number, string> = {
  6001: "The spot price moved more than 1% while building.",
  6017: "The swap no longer returns the amount quoted.",
};
const JUPITER_INSUFFICIENT_FUNDS = 6024;
const TRANSACTION_ERRORS: Record<string, string> = {
  InsufficientFundsForFee: "Not enough SOL for the network fee.",
  InsufficientFundsForRent: "Not enough SOL to keep your wallet's minimum balance after the fees.",
  AccountNotFound: "This wallet has no SOL yet.",
};

// simulateTransaction's `err`: a name ("BlockhashNotFound"), { InsufficientFundsForRent: { account_index } },
// or { InstructionError: [index, name | { Custom: code }] }.
const instructionErrorSchema = z.object({
  InstructionError: z.tuple([z.number(), z.union([z.string(), z.object({ Custom: z.number() }), z.unknown()])]),
});

export type SimulationFailure = Extract<SimulationVerdict, { ok: false }>;

const failure = (reason: SimulationReason, message: string): SimulationFailure => ({ ok: false, expired: false, message, reason });

/**
 * Plain verdict for a simulateTransaction result, with its reason; `legs` from
 * assembleHedge maps the failing instruction to a leg. `closing`: the
 * transaction closes a hedge, so Phoenix errors about the position mean it
 * changed since the quote.
 */
export function explainSimulation(result: SimulationResult, legs: readonly Leg[], { closing = false }: { closing?: boolean } = {}): SimulationVerdict {
  const { err } = result;
  if (err === null) return { ok: true, unitsConsumed: result.unitsConsumed ?? 0, loadedAccountsDataSize: result.loadedAccountsDataSize ?? null };
  if (err === "BlockhashNotFound") return { ok: false, expired: true, message: "The quote expired.", reason: "expired" };
  const parsed = instructionErrorSchema.safeParse(err);
  if (!parsed.success) {
    const name = typeof err === "string" ? err : err && typeof err === "object" ? Object.keys(err)[0] : undefined;
    const known = name ? TRANSACTION_ERRORS[name] : undefined;
    if (known) return failure("funds", known);
    return failure("other", name ? `Solana would refuse the transaction (${name}).` : "Solana would refuse the transaction.");
  }
  const [index, detail] = parsed.data.InstructionError;
  const leg = legs[index] ?? "spot";
  const custom = z.object({ Custom: z.number() }).safeParse(detail);
  const code = custom.success ? custom.data.Custom : null;
  if (code !== null && leg === "short") {
    if (PHOENIX_PRICE_MOVED[code]) return failure("priceMoved", `${SIMULATION_HEADLINES.priceMoved} ${PHOENIX_PRICE_MOVED[code]}`);
    if (closing && PHOENIX_POSITION_CHANGED[code]) {
      return failure("positionChanged", `${SIMULATION_HEADLINES.positionChanged} ${PHOENIX_POSITION_CHANGED[code]}`);
    }
    if (PHOENIX_ERRORS[code]) return failure("other", PHOENIX_ERRORS[code]);
    const reason = phoenixReason(code);
    if (reason) return failure("other", `Phoenix rejected the ${closing ? "buy-back" : "short"}: ${reason}.`);
  }
  if (leg === "spot") {
    const pool = failedPool(result.logs);
    if (pool) {
      return {
        ...failure("routeFailed", `${SIMULATION_HEADLINES.routeFailed} A pool on Jupiter's route (${pool.slice(0, 4)}…${pool.slice(-4)}) failed.`),
        failedProgram: pool,
      };
    }
    if (code !== null && JUPITER_PRICE_MOVED[code]) return failure("priceMoved", `${SIMULATION_HEADLINES.priceMoved} ${JUPITER_PRICE_MOVED[code]}`);
    if (code === JUPITER_INSUFFICIENT_FUNDS) {
      return failure(
        "funds",
        closing ? "Your wallet doesn't hold enough of the token this close sells." : "Your main USDC account doesn't hold enough USDC for the swap."
      );
    }
  }
  if (code === null && leg === "short" && detail === "InvalidAccountData") {
    return failure("other", "This wallet has no Phoenix trading account yet.");
  }
  const name = leg === "short" ? "Phoenix" : leg === "spot" ? "spot" : "compute budget";
  const what = code !== null ? `error ${code}` : typeof detail === "string" ? detail : "an error";
  return failure("other", `The ${name} leg would fail (${what}).`);
}

/**
 * The pool program that failed inside a swap: the last "Program <id> failed"
 * in the logs that isn't Jupiter, a token program, compute budget, System or
 * Phoenix (a failure propagates outward, so the pool fails first and Jupiter after it).
 */
export function failedPool(logs: readonly string[] | null): Address | null {
  let pool: Address | null = null;
  for (const line of logs ?? []) {
    const id = /^Program (\S+) failed/.exec(line)?.[1];
    if (id && !NOT_A_POOL.has(id) && isAddress(id)) pool = id;
  }
  return pool;
}

/** Phoenix's own message for an error code, from the Rise SDK's program metadata; messages with value placeholders are skipped. */
function phoenixReason(code: number): string | null {
  const message = decodeProgramError(PHOENIX_PROGRAM, code)?.message;
  return message && !message.includes("<") ? message.replace(/\.$/, "") : null;
}
