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
  failedPool,
  inspectTransaction,
  instructionFromJson,
  isDirectRoute,
  jupiterLookupTables,
  jupiterSwapInstructions,
  MAX_TRANSACTION_ACCOUNTS,
  parseJupiterBuild,
  sizeProblem,
} from "./hedge-tx";
import { MAX_TRANSACTION_BYTES } from "./math";

// Recorded 9 Dec 2026 for a public, activated Phoenix trader: Jupiter /build for
// 10 USDC → SOL (maxAccounts 32), the Phoenix SDK's $10 deposit + 0.16 SOL short,
// simulations of the assembled transaction, and Phoenix's static accounts.
const PAYER = address("D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ");
const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const WHIRLPOOL = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const OUR_TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const phoenix = phoenixJson.instructions.map(instructionFromJson);
const ourTable = { [OUR_TABLE]: lutJson.addresses.map((a) => address(a)) } as Record<Address, Address[]>;

function assemble(build: unknown, tables: Record<Address, Address[]>, computeUnitLimit = 1_400_000, extra: Instruction[] = [], phoenixFirst = false) {
  const jupiter = parseJupiterBuild(build);
  return assembleHedge({
    payer: PAYER,
    blockhash: jupiter.blockhash,
    swap: jupiterSwapInstructions(jupiter),
    phoenix: [...phoenix, ...extra],
    phoenixFirst,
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

  // routePlan as /build returns it (the recorded fixtures carry none): one pool, a split, or a hop through another token.
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const SOL = "So11111111111111111111111111111111111111112";
  const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const withPlan = (...hops: [string, string][]) =>
    parseJupiterBuild({ ...solBuildJson, routePlan: hops.map(([inputMint, outputMint]) => ({ percent: 100, swapInfo: { label: "Whirlpool", inputMint, outputMint } })) });

  it("calls a route direct when every step swaps the input straight into the output", () => {
    expect(isDirectRoute(withPlan([USDC, SOL]), USDC, SOL)).toBe(true);
    expect(isDirectRoute(withPlan([USDC, SOL], [USDC, SOL]), USDC, SOL)).toBe(true);
  });

  it("calls a route through another token, or one without a routePlan, not direct", () => {
    expect(isDirectRoute(withPlan([USDC, BONK], [BONK, SOL]), USDC, SOL)).toBe(false);
    expect(isDirectRoute(withPlan([USDC, SOL]), SOL, USDC)).toBe(false);
    expect(isDirectRoute(parseJupiterBuild(solBuildJson), USDC, SOL)).toBe(false);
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

  it("reads the fee payer, signer, instructions, blockhash, size and compute limits back from the bytes", () => {
    const tx = assemble(solBuildJson, ourTable, 362_842);
    if (!tx.ok) throw new Error("expected a transaction");
    expect(inspectTransaction(tx.transaction)).toEqual({
      payer: PAYER,
      signers: 1,
      instructions: tx.legs.length,
      blockhash: parseJupiterBuild(solBuildJson).blockhash.blockhash,
      bytes: tx.bytes,
      accounts: tx.accounts,
      staticAccounts: tx.staticAccounts,
      lookupAccounts: tx.lookupAccounts,
      computeUnitLimit: 362_842,
      computeUnitPriceMicroLamports: 16_247,
      loadedAccountsDataLimit: 14_784_146,
    });
  });

  it("counts the accounts written inline and those loaded from lookup tables", () => {
    const tx = assemble(solBuildJson, ourTable, 362_842);
    if (!tx.ok) throw new Error("expected a transaction");
    const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(tx.transaction));
    const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
    if (message.version !== 0) throw new Error("expected v0");
    expect(tx.staticAccounts).toBe(message.staticAccounts.length);
    const loaded = (message.addressTableLookups ?? []).reduce((n, l) => n + l.readonlyIndexes.length + l.writableIndexes.length, 0);
    expect(tx.lookupAccounts).toBe(loaded);
    expect(tx.staticAccounts + tx.lookupAccounts).toBe(tx.accounts);
  });

  it("puts Phoenix's instructions before the swap for a close", () => {
    const tx = assemble(solBuildJson, ourTable, 362_842, [], true);
    if (!tx.ok) throw new Error("expected a transaction");
    expect(tx.legs).toEqual(["compute", "compute", "compute", "short", "short", "short", "short", "spot", "spot", "spot"]);
    const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(tx.transaction));
    const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
    if (message.version !== 0) throw new Error("expected v0");
    const programAt = (i: number) => message.staticAccounts[message.instructions[i].programAddressIndex];
    expect(programAt(3)).toBe(phoenix[0].programAddress);
    expect(programAt(message.instructions.length - 2)).toBe(JUP);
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
      message: "The swap route needs too many accounts for a Solana transaction (74 of 64).",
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
    expect(sizeProblem({ bytes: 1_000, accounts: 70 })).toBe("The swap route needs too many accounts for a Solana transaction (70 of 64).");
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

  it("explains Phoenix not filling the whole short (0x6002) as a price move", () => {
    expect(explainSimulation(partialFillSim, order)).toEqual({
      ok: false,
      expired: false,
      reason: "priceMoved",
      message: "Price moved, refresh the quote. Phoenix can't fill the whole order within 1% of the mark price right now.",
    });
  });

  it("treats an unknown blockhash as an expired quote", () => {
    expect(explainSimulation(blockhashSim, order)).toEqual({ ok: false, expired: true, reason: "expired", message: "The quote expired." });
  });

  const fail = (err: unknown, logs: string[] = [], closing = false) => {
    const verdict = explainSimulation({ err, logs, unitsConsumed: 0 }, order, { closing });
    if (verdict.ok) throw new Error("expected a failure");
    return verdict;
  };
  const at = (leg: number, code: number) => ({ InstructionError: [leg, { Custom: code }] });

  it("explains the other failures in plain words", () => {
    expect(fail(at(8, 0x4001))).toMatchObject({ reason: "other", message: "Phoenix hasn't activated this wallet for trading yet." });
    expect(fail(at(8, 0x5001)).message).toBe("Phoenix says the deposit isn't enough margin for this short.");
    expect(fail(at(8, 0x2101)).message).toBe("This Phoenix market isn't taking new positions right now.");
    expect(fail(at(8, 0x6005)).message).toBe("This Phoenix market has reached its open interest cap.");
    expect(fail(at(7, 0x9001))).toMatchObject({ reason: "other", message: "Phoenix rejected the short: Insufficient collateral balance." });
    expect(fail(at(4, 99))).toMatchObject({ reason: "other", message: "The spot leg would fail (error 99)." });
  });

  it("says the price moved for Jupiter's slippage and exact-out errors and Phoenix's price bands", () => {
    // Jupiter's own failure: no pool failed before it.
    const slippage = [
      `Program ${JUP} invoke [1]`,
      "Program log: Instruction: Route",
      `Program ${WHIRLPOOL} invoke [2]`,
      `Program ${WHIRLPOOL} success`,
      "Program log: AnchorError occurred. Error Code: SlippageToleranceExceeded. Error Number: 6001. Error Message: Slippage tolerance exceeded.",
      `Program ${JUP} failed: custom program error: 0x1771`,
    ];
    expect(fail(at(4, 6001), slippage)).toEqual({
      ok: false,
      expired: false,
      reason: "priceMoved",
      message: "Price moved, refresh the quote. The spot price moved more than 1% while building.",
    });
    expect(fail(at(4, 6017))).toMatchObject({ reason: "priceMoved", message: expect.stringMatching(/^Price moved, refresh the quote\. /) });
    expect(fail(at(8, 0x6006))).toMatchObject({ reason: "priceMoved", message: "Price moved, refresh the quote. The price moved outside Phoenix's allowed band." });
    expect(fail(at(8, 0x600d))).toMatchObject({ reason: "priceMoved" });
  });

  it("names the pool that failed inside the swap, past Jupiter and the token program", () => {
    const logs = [
      "Program ComputeBudget111111111111111111111111111111 invoke [1]",
      "Program ComputeBudget111111111111111111111111111111 success",
      `Program ${JUP} invoke [1]`,
      "Program log: Instruction: Route",
      `Program ${WHIRLPOOL} invoke [2]`,
      "Program log: Instruction: SwapV2",
      "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [3]",
      "Program log: Instruction: TransferChecked",
      "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA consumed 6238 of 1351802 compute units",
      "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA success",
      "Program log: AnchorError occurred. Error Code: InvalidTickArraySequence. Error Number: 6023. Error Message: Invalid tick array sequence provided for instruction..",
      `Program ${WHIRLPOOL} consumed 48671 of 1388410 compute units`,
      `Program ${WHIRLPOOL} failed: custom program error: 0x1787`,
      `Program ${JUP} consumed 60291 of 1400000 compute units`,
      `Program ${JUP} failed: custom program error: 0x1787`,
    ];
    expect(failedPool(logs)).toBe(WHIRLPOOL);
    expect(fail(at(4, 6023), logs)).toEqual({
      ok: false,
      expired: false,
      reason: "routeFailed",
      failedProgram: WHIRLPOOL,
      message: "Pool route failed, trying another route. A pool on Jupiter's route (whir…tyCc) failed.",
    });
    // A pool failing for want of tokens still fails as the pool: the token program is passed over.
    expect(failedPool([...logs.slice(0, 8), "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1", ...logs.slice(12)])).toBe(
      WHIRLPOOL
    );
    expect(failedPool(["Program log: hello", `Program ${JUP} failed: custom program error: 0x1771`])).toBeNull();
  });

  it("says the position changed for a close whose buy-back or withdrawal no longer matches Phoenix", () => {
    expect(fail(at(8, 0x600c), [], true)).toMatchObject({
      reason: "positionChanged",
      message: "Position changed on Phoenix. The buy-back no longer matches your short.",
    });
    expect(fail(at(8, 0x6004), [], true)).toMatchObject({ reason: "positionChanged" });
    expect(fail(at(8, 0x4003), [], true)).toMatchObject({ reason: "positionChanged", message: "Position changed on Phoenix. Phoenix shows no short to buy back." });
    expect(fail(at(8, 0x5004), [], true)).toMatchObject({ reason: "positionChanged" });
    expect(fail(at(8, 0x9001), [], true)).toMatchObject({ reason: "positionChanged", message: "Position changed on Phoenix. Phoenix no longer holds what this close withdraws." });
    // Opening: the same code isn't about a position.
    expect(fail(at(8, 0x9001))).toMatchObject({ reason: "other" });
  });

  it("marks missing SOL or USDC as funds", () => {
    expect(fail("InsufficientFundsForFee")).toMatchObject({ reason: "funds", message: "Not enough SOL for the network fee." });
    expect(fail({ InsufficientFundsForRent: { account_index: 0 } })).toMatchObject({
      reason: "funds",
      message: "Not enough SOL to keep your wallet's minimum balance after the fees.",
    });
    expect(fail(at(3, 6024))).toMatchObject({ reason: "funds", message: "Your main USDC account doesn't hold enough USDC for the swap." });
    expect(fail("AlreadyProcessed")).toMatchObject({ reason: "other", message: "Solana would refuse the transaction (AlreadyProcessed)." });
  });
});
