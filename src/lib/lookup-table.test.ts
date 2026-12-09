import { address, getBase58Decoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Blockhash } from "@solana/kit";
import { describe, expect, it } from "vitest";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import { buildLookupTableTransactions, MAX_LOOKUP_TABLE_ADDRESSES } from "./lookup-table";

// Phoenix's static accounts for all 115 markets, recorded 9 Dec 2026.
const AUTHORITY = address("GzhUaWhZcmoUDfNRWcZsSdUMBmsdsA1PhQ6gTZWQoPhw");
const ADDRESSES = lutJson.addresses.map((a) => address(a));
const BLOCKHASH = { blockhash: "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn" as Blockhash, lastValidBlockHeight: 400_000_000n };
const ALT_PROGRAM = "AddressLookupTab1e1111111111111111111111111";

function decode(base64: string) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
  return { tx, message: getCompiledTransactionMessageDecoder().decode(tx.messageBytes), bytes: getBase64Encoder().encode(base64).length };
}

describe("buildLookupTableTransactions", () => {
  it("creates a table and fills it with every address, each transaction inside Solana's size limit", async () => {
    const result = await buildLookupTableTransactions({
      authority: AUTHORITY,
      blockhash: BLOCKHASH,
      addresses: ADDRESSES,
      table: { kind: "new", recentSlot: 479_390_000n },
    });
    expect(result.adding).toBe(242);
    expect(result.transactions.length).toBeGreaterThan(1);

    let added = 0;
    result.transactions.forEach((t, i) => {
      const { tx, message, bytes } = decode(t);
      if (message.version === 1) throw new Error("expected a legacy transaction");
      expect(bytes).toBeLessThanOrEqual(1_232);
      // The wallet is the only signer: it pays and owns the table.
      expect(Object.keys(tx.signatures)).toEqual([AUTHORITY]);
      const program = message.staticAccounts.indexOf(address(ALT_PROGRAM));
      const ixs = message.instructions.filter((ix) => ix.programAddressIndex === program);
      if (i === 0) expect(ixs[0].data?.[0]).toBe(0); // CreateLookupTable first
      for (const ix of ixs) {
        // ExtendLookupTable: u32 discriminator 2, u64 count, then 32 bytes per address.
        if (ix.data?.[0] === 2) added += Number(new DataView(ix.data.buffer, ix.data.byteOffset).getBigUint64(4, true));
      }
    });
    expect(added).toBe(242);
  });

  it("derives the table address from the wallet and the slot", async () => {
    const a = await buildLookupTableTransactions({ authority: AUTHORITY, blockhash: BLOCKHASH, addresses: ADDRESSES, table: { kind: "new", recentSlot: 1n } });
    const b = await buildLookupTableTransactions({ authority: AUTHORITY, blockhash: BLOCKHASH, addresses: ADDRESSES, table: { kind: "new", recentSlot: 2n } });
    expect(a.lookupTable).not.toBe(b.lookupTable);
  });

  it("only adds what an existing table is missing", async () => {
    const table = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
    const result = await buildLookupTableTransactions({
      authority: AUTHORITY,
      blockhash: BLOCKHASH,
      addresses: ADDRESSES,
      table: { kind: "existing", address: table, addresses: ADDRESSES.slice(0, 200) },
    });
    expect(result).toMatchObject({ lookupTable: table, adding: 42 });
    expect(result.transactions).toHaveLength(2);
  });

  it("builds nothing when the table already holds every address", async () => {
    const table = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
    const result = await buildLookupTableTransactions({
      authority: AUTHORITY,
      blockhash: BLOCKHASH,
      addresses: ADDRESSES,
      table: { kind: "existing", address: table, addresses: ADDRESSES },
    });
    expect(result).toEqual({ lookupTable: table, transactions: [], adding: 0 });
  });

  it("adds each address once", async () => {
    const twice = [...ADDRESSES, ...ADDRESSES];
    const result = await buildLookupTableTransactions({ authority: AUTHORITY, blockhash: BLOCKHASH, addresses: twice, table: { kind: "new", recentSlot: 1n } });
    expect(result.adding).toBe(242);
  });

  it("refuses more addresses than a table can hold", async () => {
    const tooMany = Array.from({ length: MAX_LOOKUP_TABLE_ADDRESSES + 1 }, (_, i) => {
      const bytes = new Uint8Array(32);
      new DataView(bytes.buffer).setUint32(0, i + 1);
      return address(getBase58Decoder().decode(bytes));
    });
    await expect(
      buildLookupTableTransactions({ authority: AUTHORITY, blockhash: BLOCKHASH, addresses: tooMany, table: { kind: "new", recentSlot: 1n } })
    ).rejects.toThrow("A lookup table holds at most 256 addresses; Phoenix needs 257.");
  });
});
