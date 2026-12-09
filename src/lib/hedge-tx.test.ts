import {
  AccountRole,
  address,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getBase64Encoder,
  type Address,
  type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import jupBuildJson from "./__fixtures__/hedge/jupiter-build-jup-max64.json";
import solBuildJson from "./__fixtures__/hedge/jupiter-build-sol.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import phoenixJson from "./__fixtures__/hedge/phoenix-hedge-ixs-sol.json";
import blockhashSim from "./__fixtures__/hedge/simulation-blockhash-not-found.json";
import okSim from "./__fixtures__/hedge/simulation-hedge-ok.json";
import partialFillSim from "./__fixtures__/hedge/simulation-hedge-partial-fill.json";
import {
  assembleHedge,
  ataCreations,
  computeUnitPriceOf,
  explainSimulation,
  inspectTransaction,
  instructionFromJson,
  jupiterLookupTables,
  jupiterSwapInstructions,
  MAX_TRANSACTION_ACCOUNTS,
  MAX_TRANSACTION_BYTES,
  parseJupiterBuild,
  sizeProblem,
} from "./hedge-tx";

// Recorded 9 Dec 2026 for a public, activated Phoenix trader: Jupiter /build for
// 10 USDC → SOL (maxAccounts 32), the Phoenix SDK's $10 deposit + 0.16 SOL short,
// simulations of the assembled transaction, and Phoenix's static accounts.
const PAYER = address("D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ");
const OUR_TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const phoenix = phoenixJson.instructions.map(instructionFromJson);
const ourTable = { [OUR_TABLE]: lutJson.addresses.map((a) => address(a)) } as Record<Address, Address[]>;

function assemble(build: unknown, tables: Record<Address, Address[]>, computeUnitLimit = 1_400_000, extra: Instruction[] = []) {
  const jupiter = parseJupiterBuild(build);
  return assembleHedge({
    payer: PAYER,
    blockhash: jupiter.blockhash,
    swap: jupiterSwapInstructions(jupiter),
    phoenix: [...phoenix, ...extra],
    computeUnitLimit,
    computeUnitPrice: computeUnitPriceOf(jupiter),
    loadedAccountsDataLimit: 14_784_146,
    lookupTables: { ...jupiterLookupTables(jupiter), ...tables },
  });
}

describe("Jupiter /build", () => {
  it("reads the quote, the blockhash and the priority fee price", () => {
    const build = parseJupiterBuild(solBuildJson);
    expect(build.outAmount).toBe(164_612_832n);
    expect(build.minOutAmount).toBe(162_966_704n);
    expect(build.blockhash.lastValidBlockHeight).toBeGreaterThan(0n);
    expect(computeUnitPriceOf(build)).toBe(16_247);
  });

  it("keeps the swap's own instructions and leaves the compute budget to us", () => {
    const ixs = jupiterSwapInstructions(parseJupiterBuild(solBuildJson));
    // setup (create the SOL account) + swap + cleanup (unwrap)
    expect(ixs).toHaveLength(3);
    expect(ixs.some((ix) => ix.programAddress === "ComputeBudget111111111111111111111111111111")).toBe(false);
  });

  it("rejects a response without the swap", () => {
    expect(() => parseJupiterBuild({ error: "No routes found" })).toThrow();
  });
});

describe("assembleHedge", () => {
  it("builds one v0 transaction: compute budget, swap, deposit and short, inside Solana's limits", () => {
    const tx = assemble(solBuildJson, ourTable, 362_842);
    expect(tx.ok).toBe(true);
    if (!tx.ok) return;
    expect(tx.bytes).toBeLessThanOrEqual(MAX_TRANSACTION_BYTES);
    expect(tx.accounts).toBeLessThanOrEqual(MAX_TRANSACTION_ACCOUNTS);
    expect(tx.legs).toEqual(["compute", "compute", "compute", "spot", "spot", "spot", "short", "short", "short", "short"]);

    const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(tx.transaction));
    expect(Object.keys(decoded.signatures)).toEqual([PAYER]);
    const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
    expect(message.version).toBe(0);
    if (message.version !== 0) return;
    expect(message.instructions).toHaveLength(10);
    // SetComputeUnitLimit(362,842), SetComputeUnitPrice(16,247), SetLoadedAccountsDataSizeLimit(14,784,146).
    expect([...(message.instructions[0].data ?? [])]).toEqual([2, 0x5a, 0x89, 0x05, 0x00]);
    expect(message.instructions[1].data?.[0]).toBe(3);
    expect([...(message.instructions[2].data ?? [])]).toEqual([4, 0x92, 0x96, 0xe1, 0x00]);
    expect(message.addressTableLookups?.map((l) => l.lookupTableAddress)).toContain(OUR_TABLE);
    expect(tx.bytes).toBe(decoded.messageBytes.length + 1 + 64);
  });

  it("refuses a transaction that needs a signer besides the wallet", () => {
    const cosigned: Instruction = {
      programAddress: address("11111111111111111111111111111111"),
      accounts: [{ address: address("FnEtUQVmzAWZ96CBUEeHb3QDPuTU5bMMm3j5d7oTekVB"), role: AccountRole.READONLY_SIGNER }],
      data: new Uint8Array(),
    };
    expect(assemble(solBuildJson, ourTable, 362_842, [cosigned])).toMatchObject({
      ok: false,
      message: "This transaction needs a signature besides your wallet's, so FundFlow won't send it.",
    });
  });

  it("reads the fee payer, the one signer and the instruction count back from the bytes", () => {
    const tx = assemble(solBuildJson, ourTable, 362_842);
    if (!tx.ok) throw new Error("expected a transaction");
    expect(inspectTransaction(tx.transaction)).toEqual({ payer: PAYER, signers: 1, instructions: tx.legs.length });
  });

  it("needs FundFlow's table: with Jupiter's tables alone the same hedge is bigger", () => {
    const withOurs = assemble(solBuildJson, ourTable);
    const jupiterOnly = assemble(solBuildJson, {});
    expect(withOurs.ok).toBe(true);
    if (!withOurs.ok || jupiterOnly.bytes === null) return;
    expect(jupiterOnly.bytes).toBeGreaterThan(withOurs.bytes + 200);
  });

  it("refuses a route that locks more than 64 accounts, counting inline and table accounts", () => {
    // A 5-hop JUP route built with maxAccounts 64, the Phoenix legs and the compute budget: 74 accounts.
    expect(assemble(jupBuildJson, ourTable)).toEqual({
      ok: false,
      message: "The swap route needs too many accounts for one transaction (74 of 64).",
      accounts: 74,
      bytes: null,
    });
  });
});

describe("sizeProblem", () => {
  it("passes a transaction inside both limits", () => {
    expect(sizeProblem({ bytes: 1_232, accounts: 64 })).toBeNull();
  });

  it("explains a transaction over 1,232 bytes", () => {
    expect(sizeProblem({ bytes: 1_310, accounts: 40 })).toBe("The transaction is too large for Solana (1,310 of 1,232 bytes).");
  });

  it("explains a transaction over 64 accounts", () => {
    expect(sizeProblem({ bytes: 1_000, accounts: 70 })).toBe("The swap route needs too many accounts for one transaction (70 of 64).");
  });
});

describe("ataCreations", () => {
  it("finds the token accounts the swap and the deposit create if missing", () => {
    const jupiter = parseJupiterBuild(solBuildJson);
    const created = ataCreations([...jupiterSwapInstructions(jupiter), ...phoenix]);
    expect(created).toHaveLength(2);
    expect(new Set(created).size).toBe(2);
  });
});

describe("explainSimulation", () => {
  const legs = assemble(solBuildJson, ourTable);
  const order = legs.ok ? legs.legs : [];

  it("passes a clean simulation and reports the compute it used", () => {
    expect(explainSimulation(okSim, order)).toEqual({ ok: true, unitsConsumed: 302_368, loadedAccountsDataSize: null });
    expect(explainSimulation({ ...okSim, loadedAccountsDataSize: 12_320_121 }, order)).toEqual({
      ok: true,
      unitsConsumed: 302_368,
      loadedAccountsDataSize: 12_320_121,
    });
  });

  it("explains Phoenix not filling the whole short (0x6002)", () => {
    expect(explainSimulation(partialFillSim, order)).toEqual({
      ok: false,
      expired: false,
      message: "Phoenix can't fill the whole order within 1% of the mark price right now, so neither leg would happen.",
    });
  });

  it("treats an unknown blockhash as an expired quote", () => {
    expect(explainSimulation(blockhashSim, order)).toEqual({ ok: false, expired: true, message: "The quote expired." });
  });

  it("explains the other failures in plain words", () => {
    const fail = (err: unknown) => {
      const verdict = explainSimulation({ err, logs: [], unitsConsumed: 0 }, order);
      if (verdict.ok) throw new Error("expected a failure");
      return verdict;
    };
    const at = (leg: number, code: number) => ({ InstructionError: [leg, { Custom: code }] });
    expect(fail(at(8, 0x4001)).message).toBe("Phoenix hasn't activated this wallet for trading yet.");
    expect(fail(at(8, 0x5001)).message).toBe("Phoenix says the deposit isn't enough margin for this short.");
    expect(fail(at(8, 0x2101)).message).toBe("This Phoenix market isn't taking new positions right now.");
    expect(fail(at(8, 0x6005)).message).toBe("This Phoenix market has reached its open interest cap.");
    expect(fail(at(3, 6001)).message).toBe("The spot price moved more than 1% while building. Try again.");
    expect(fail(at(3, 6024)).message).toBe("Your main USDC account doesn't hold enough USDC for the swap.");
    expect(fail("InsufficientFundsForFee").message).toBe("Not enough SOL for the network fee.");
    expect(fail(at(7, 0x9001)).message).toBe("Phoenix rejected the short: Insufficient collateral balance.");
    expect(fail(at(4, 99)).message).toBe("The spot leg would fail (error 99).");
  });
});
