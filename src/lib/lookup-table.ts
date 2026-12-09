// FundFlow's Phoenix address lookup table: the unsigned transactions that create
// it and fill it with Phoenix's static accounts, for the owner to sign in their
// own wallet on /dev/lut. The wallet pays for and owns the table.
import {
  findAddressLookupTablePda,
  getCreateLookupTableInstruction,
  getExtendLookupTableInstruction,
} from "@solana-program/address-lookup-table";
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
} from "@solana/kit";

import { MAX_TRANSACTION_BYTES } from "@/lib/hedge-tx";

/** A lookup table holds up to 256 addresses. */
export const MAX_LOOKUP_TABLE_ADDRESSES = 256;

export type LookupTablePlan = { lookupTable: Address; transactions: string[]; adding: number };

/**
 * Transactions (base64, unsigned) that leave the table holding every address:
 * for a new table, CreateLookupTable then ExtendLookupTable; for an existing
 * one, only the missing addresses. Each transaction fits 1,232 bytes, so they
 * go one after another; the first must land before the rest.
 */
export async function buildLookupTableTransactions(input: {
  authority: Address;
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint };
  addresses: readonly Address[];
  table: { kind: "new"; recentSlot: bigint } | { kind: "existing"; address: Address; addresses: readonly Address[] };
}): Promise<LookupTablePlan> {
  const wanted = [...new Set(input.addresses)];
  if (wanted.length > MAX_LOOKUP_TABLE_ADDRESSES) {
    throw new Error(`A lookup table holds at most ${MAX_LOOKUP_TABLE_ADDRESSES} addresses; Phoenix needs ${wanted.length}.`);
  }
  const signer = createNoopSigner(input.authority);
  let lookupTable: Address;
  let pending: Instruction[] = [];
  let missing: Address[];
  if (input.table.kind === "new") {
    const [pda, bump] = await findAddressLookupTablePda({ authority: input.authority, recentSlot: input.table.recentSlot });
    lookupTable = pda;
    pending = [getCreateLookupTableInstruction({ address: [pda, bump], authority: signer, payer: signer, recentSlot: input.table.recentSlot, bump })];
    missing = wanted;
  } else {
    lookupTable = input.table.address;
    const held = new Set(input.table.addresses);
    missing = wanted.filter((a) => !held.has(a));
    if (held.size + missing.length > MAX_LOOKUP_TABLE_ADDRESSES) {
      throw new Error(`The table has room for ${MAX_LOOKUP_TABLE_ADDRESSES - held.size} more addresses; Phoenix needs ${missing.length}.`);
    }
  }

  const compile = (instructions: Instruction[]) =>
    compileTransaction(
      pipe(
        createTransactionMessage({ version: "legacy" }),
        (m) => setTransactionMessageFeePayerSigner(signer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(input.blockhash, m),
        (m) => appendTransactionMessageInstructions(instructions, m)
      )
    );
  const extend = (addresses: Address[]) =>
    getExtendLookupTableInstruction({ address: lookupTable, authority: signer, payer: signer, addresses });
  const fits = (instructions: Instruction[]) => getTransactionEncoder().encode(compile(instructions)).length <= MAX_TRANSACTION_BYTES;

  // Greedy: as many addresses per transaction as fit, one ExtendLookupTable each.
  const transactions: string[] = [];
  let batch: Address[] = [];
  for (const a of missing) {
    if (fits([...pending, extend([...batch, a])])) {
      batch.push(a);
      continue;
    }
    transactions.push(getBase64EncodedWireTransaction(compile([...pending, extend(batch)])));
    pending = [];
    batch = [a];
  }
  if (batch.length) transactions.push(getBase64EncodedWireTransaction(compile([...pending, extend(batch)])));
  else if (pending.length) transactions.push(getBase64EncodedWireTransaction(compile(pending)));
  return { lookupTable, transactions, adding: missing.length };
}
