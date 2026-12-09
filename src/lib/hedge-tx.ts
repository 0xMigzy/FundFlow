// One-click Phoenix hedge, the transaction itself: Jupiter's swap instructions
// plus the Phoenix SDK's deposit and short, compiled as one v0 transaction with
// lookup tables. Pure: no network, so it runs the same in tests and the route.
// Research and limits: docs/research/atomic-hedges.md.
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
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { decodeProgramError } from "@ellipsis-labs/rise";
import { z } from "zod";

import { formatInteger } from "@/lib/math";

/** Solana's packet limit for a v0 transaction, signatures included. */
export const MAX_TRANSACTION_BYTES = 1_232;
/** Accounts one transaction may lock. */
export const MAX_TRANSACTION_ACCOUNTS = 64;
/** Price the swap and the short may slip before the transaction fails: 1%. */
export const HEDGE_SLIPPAGE_BPS = 100;

const COMPUTE_BUDGET = address("ComputeBudget111111111111111111111111111111");
const ASSOCIATED_TOKEN = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const PHOENIX_PROGRAM = address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");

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

/** Setup, swap, cleanup and other instructions; the compute budget is set once for the whole hedge. */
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

/** Which part of the hedge each instruction belongs to, in transaction order. */
export type Leg = "compute" | "spot" | "short";

export type AssembledHedge =
  | { ok: true; transaction: string; bytes: number; accounts: number; legs: Leg[] }
  | { ok: false; message: string; accounts: number; bytes: number | null };

/**
 * Compiles compute budget + Jupiter swap + Phoenix deposit and short into one
 * unsigned v0 transaction (base64, with an empty signature for the wallet), or
 * says why it can't go to the wallet: over 64 locked accounts, over 1,232
 * bytes, or a signer besides the wallet.
 */
export function assembleHedge(input: {
  payer: Address;
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint };
  swap: Instruction[];
  phoenix: Instruction[];
  computeUnitLimit: number;
  computeUnitPrice: number;
  loadedAccountsDataLimit: number;
  lookupTables: Record<Address, Address[]>;
}): AssembledHedge {
  const instructions = [
    ...computeBudget(input.computeUnitLimit, input.computeUnitPrice, input.loadedAccountsDataLimit),
    ...input.swap,
    ...input.phoenix,
  ];
  const legs: Leg[] = [
    "compute",
    "compute",
    "compute",
    ...input.swap.map((): Leg => "spot"),
    ...input.phoenix.map((): Leg => "short"),
  ];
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
  return { ok: true, transaction: getBase64EncodedWireTransaction(transaction), bytes, accounts: accounts.size, legs };
}

/** The fee payer, signer count and instruction count of a built transaction, read from its bytes. */
export function inspectTransaction(transactionBase64: string): { payer: Address; signers: number; instructions: number } {
  const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(transactionBase64));
  const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
  if (message.version !== 0) throw new Error("FundFlow only builds v0 transactions.");
  return { payer: message.staticAccounts[0], signers: message.header.numSignerAccounts, instructions: message.instructions.length };
}

/** Why Solana would refuse the transaction before running it, or null. */
export function sizeProblem({ bytes, accounts }: { bytes: number; accounts: number }): string | null {
  if (accounts > MAX_TRANSACTION_ACCOUNTS) {
    return `The swap route needs too many accounts for one transaction (${formatInteger(accounts)} of ${formatInteger(MAX_TRANSACTION_ACCOUNTS)}).`;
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

export type SimulationVerdict =
  | { ok: true; unitsConsumed: number; loadedAccountsDataSize: number | null }
  | { ok: false; expired: boolean; message: string };

// Phoenix program errors (decoded with the Rise SDK's program metadata).
const PHOENIX_ERRORS: Record<number, string> = {
  0x4001: "Phoenix hasn't activated this wallet for trading yet.",
  0x5001: "Phoenix says the deposit isn't enough margin for this short.",
  0x2101: "This Phoenix market isn't taking new positions right now.",
  0x6002: "Phoenix can't fill the whole order within 1% of the mark price right now, so neither leg would happen.",
  0x6005: "This Phoenix market has reached its open interest cap.",
  0x6006: "The price moved outside Phoenix's allowed band. Try again.",
  0x600d: "The price moved outside Phoenix's allowed band. Try again.",
  0x3001: "Phoenix's mark price for this market is stale right now. Try again shortly.",
};
// Jupiter aggregator errors (https://dev.jup.ag/docs/swap/common-errors).
const JUPITER_ERRORS: Record<number, string> = {
  6001: "The spot price moved more than 1% while building. Try again.",
  6024: "Your main USDC account doesn't hold enough USDC for the swap.",
};
const TRANSACTION_ERRORS: Record<string, string> = {
  InsufficientFundsForFee: "Not enough SOL for the network fee.",
  InsufficientFundsForRent: "Not enough SOL to keep your wallet's minimum balance after the fees.",
  AccountNotFound: "This wallet has no SOL yet.",
};

// simulateTransaction's `err`: a name ("BlockhashNotFound") or { InstructionError: [index, name | { Custom: code }] }.
const instructionErrorSchema = z.object({
  InstructionError: z.tuple([z.number(), z.union([z.string(), z.object({ Custom: z.number() }), z.unknown()])]),
});

/** Plain verdict for a simulateTransaction result; `legs` from assembleHedge maps the failing instruction to a leg. */
export function explainSimulation(result: SimulationResult, legs: readonly Leg[]): SimulationVerdict {
  const { err } = result;
  if (err === null) return { ok: true, unitsConsumed: result.unitsConsumed ?? 0, loadedAccountsDataSize: result.loadedAccountsDataSize ?? null };
  if (err === "BlockhashNotFound") return { ok: false, expired: true, message: "The quote expired." };
  if (typeof err === "string") {
    return { ok: false, expired: false, message: TRANSACTION_ERRORS[err] ?? `Solana would refuse the transaction (${err}).` };
  }
  const parsed = instructionErrorSchema.safeParse(err);
  if (!parsed.success) return { ok: false, expired: false, message: "Solana would refuse the transaction." };
  const [index, detail] = parsed.data.InstructionError;
  const leg = legs[index] ?? "spot";
  const custom = z.object({ Custom: z.number() }).safeParse(detail);
  const code = custom.success ? custom.data.Custom : null;
  if (code !== null && leg === "short") {
    const known = PHOENIX_ERRORS[code];
    if (known) return { ok: false, expired: false, message: known };
    const reason = phoenixReason(code);
    if (reason) return { ok: false, expired: false, message: `Phoenix rejected the short: ${reason}.` };
  }
  if (code !== null && leg === "spot" && JUPITER_ERRORS[code]) return { ok: false, expired: false, message: JUPITER_ERRORS[code] };
  if (code === null && leg === "short" && detail === "InvalidAccountData") {
    return { ok: false, expired: false, message: "This wallet has no Phoenix trading account yet." };
  }
  const name = leg === "short" ? "Phoenix" : leg === "spot" ? "spot" : "compute budget";
  const what = code !== null ? `error ${code}` : typeof detail === "string" ? detail : "an error";
  return { ok: false, expired: false, message: `The ${name} leg would fail (${what}).` };
}

/** Phoenix's own message for an error code, from the Rise SDK's program metadata; messages with value placeholders are skipped. */
function phoenixReason(code: number): string | null {
  const message = decodeProgramError(PHOENIX_PROGRAM, code)?.message;
  return message && !message.includes("<") ? message.replace(/\.$/, "") : null;
}
