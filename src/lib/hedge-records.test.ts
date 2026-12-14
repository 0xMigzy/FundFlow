import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import positions from "./__fixtures__/hedge/phoenix-positions.json";
import tradesHistory from "./__fixtures__/hedge/phoenix-trades-history.json";
import closeSimulation from "./__fixtures__/hedge/simulation-close-ok.json";
import openTx from "./__fixtures__/hedge/transaction-hedge-open-sol.json";
import {
  atomicHedgeClose,
  atomicHedgeOpen,
  findClosedPositionFunding,
  findPhoenixFill,
  hedgeState,
  loadHedges,
  loadSnapshots,
  migrateHedges,
  reservedMarginUnits,
  saveHedgeClose,
  saveHedgeOpen,
  saveSnapshot,
  saveSpotSale,
  setRealisedFunding,
  spotSaleFromTransaction,
  walletsWithOpenHedges,
  withdrawalFromTransaction,
  type HedgeOpen,
  type SpotSale,
} from "./hedge-records";

// The first live hedge (9 Dec 2026), one transaction: 10 USDC → 0.161500645
// SOL on Jupiter, then 10 USDC deposited and 0.16 SOL shorted on Phoenix at
// $61.95. Earlier two-signature records are that transaction cut to each step.
const SIGNATURE = "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U";
const WALLET = "7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const SOL_PRICE = 62;
const SOL_SPOT = { symbol: "sol", spotMint: SOL_MINT, spotDecimals: 9 };

const logs = openTx.meta.logMessages;
const phoenixStart = logs.indexOf("Program EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy invoke [1]");
const usdcOf = (amount: number) => ({ mint: USDC, owner: WALLET, uiTokenAmount: { amount: String(amount) } });
const tx = (signature: string, meta: Record<string, unknown>, blockTime = openTx.blockTime) => ({
  blockTime,
  meta: { err: null, fee: 5_000, ...meta },
  transaction: { signatures: [signature], message: { accountKeys: [WALLET] } },
});
const jupiterReturn = (units: bigint) => {
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(units);
  return `Program return: JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 ${data.toString("base64")}`;
};
const openFill = findPhoenixFill(tradesHistory, SIGNATURE)!;

// An earlier two-signature open's swap alone. Jupiter unwraps the SOL into the wallet, so no wrapped SOL balance shows.
const buySolTx = tx(SIGNATURE, {
  fee: 7_558,
  logMessages: logs.slice(0, phoenixStart),
  preTokenBalances: [usdcOf(26_334_824)],
  postTokenBalances: [usdcOf(16_334_824)],
});
// Phoenix's deposit and market order alone.
const shortTx = tx("SHORT", { logMessages: logs.slice(phoenixStart) }, openTx.blockTime + 5);

// Closing: the recorded close simulation (Phoenix buys back 0.16 SOL and withdraws 9.8 USDC; Jupiter sells 0.1615 SOL), landed as one transaction.
const closeLogs = closeSimulation.logs;
const closePhoenixStart = closeLogs.indexOf("Program EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih invoke [1]");
const CLOSED_AT = 1_796_900_000;
const closeTx = tx(
  "CLOSE",
  {
    logMessages: closeLogs,
    preBalances: [1_000_000_000],
    postBalances: [1_000_000_000 - 161_500_645 - 5_000],
    preTokenBalances: [usdcOf(6_334_824)],
    postTokenBalances: [usdcOf(6_334_824 + 9_800_000 + 10_019_070)],
  },
  CLOSED_AT
);
const buyFill = { signature: "CLOSE", symbol: "SOL", baseDelta: 0.16, priceUsd: 62.08, feesUsd: 0.003477 };
// The buy-back and withdrawal alone (an earlier two-signature close's step 1), and the sale alone (its step 2).
const buyBackTx = tx("BUYBACK", { logMessages: closeLogs.slice(closePhoenixStart) }, CLOSED_AT);
const sellSolTx = tx(
  "SELL",
  {
    logMessages: closeLogs.slice(0, closePhoenixStart),
    preBalances: [1_000_000_000],
    postBalances: [1_000_000_000 - 161_500_645 - 5_000],
    preTokenBalances: [usdcOf(6_334_824)],
    postTokenBalances: [usdcOf(6_334_824 + 10_019_070)],
  },
  CLOSED_AT + 10
);

describe("findPhoenixFill", () => {
  it("finds the hedge's own fill in Phoenix's trade history", () => {
    expect(findPhoenixFill(tradesHistory, SIGNATURE)).toEqual({ signature: SIGNATURE, symbol: "SOL", baseDelta: -0.16, priceUsd: 61.95, feesUsd: 0.00347 });
    expect(findPhoenixFill(tradesHistory, "unknown")).toBeNull();
  });
});

describe("findClosedPositionFunding", () => {
  // Recorded 9 Dec 2026 after the hedge closed at 15:05:28 UTC (block time 1,796,828,728).
  it("finds the funding of the position the transaction closed, by its block time", () => {
    expect(findClosedPositionFunding(positions, "SOL", 1_796_828_728)).toBe(0.000112);
  });

  it("is null until Phoenix has indexed that close, or for another market", () => {
    expect(findClosedPositionFunding(positions, "SOL", 1_796_828_727)).toBeNull();
    expect(findClosedPositionFunding(positions, "ETH", 1_796_828_728)).toBeNull();
    expect(findClosedPositionFunding({ data: [] }, "SOL", 1_796_828_728)).toBeNull();
  });
});

describe("atomicHedgeOpen", () => {
  it("reads the coins bought, the USDC they cost besides the deposit, and Phoenix's short, with the network fee once", () => {
    expect(atomicHedgeOpen({ transaction: openTx, fill: openFill, solPriceUsd: SOL_PRICE, spot: SOL_SPOT, leverage: 1 })).toEqual({
      signature: SIGNATURE,
      wallet: WALLET,
      symbol: "SOL",
      state: "open",
      spotMint: SOL_MINT,
      spotDecimals: 9,
      spotUnits: "161500645",
      // 20 USDC left the wallet: 10 for the swap, 10 deposited on Phoenix.
      spotCostUnits: "10000000",
      // 0.16 × $61.95 at 1×.
      marginUnits: "9912000",
      shortSize: "0.16",
      shortEntryUsd: 61.95,
      feesUsd: openFill.feesUsd + 0.000007558 * SOL_PRICE,
      networkFeeLamports: 7_558,
      openedAt: 1_796_825_849,
      shortSignature: SIGNATURE,
    });
  });

  it("reads the whole USDC decrease as the swap's cost when idle margin covered the short", () => {
    const noDeposit = tx(SIGNATURE, {
      fee: 7_558,
      logMessages: logs.filter((l) => !l.includes("to global vault")),
      preTokenBalances: [usdcOf(26_334_824)],
      postTokenBalances: [usdcOf(16_334_824)],
    });
    expect(atomicHedgeOpen({ transaction: noDeposit, fill: openFill, solPriceUsd: SOL_PRICE, spot: SOL_SPOT, leverage: 2 })).toMatchObject({
      spotCostUnits: "10000000",
      marginUnits: "4956000",
    });
  });

  it("refuses a failed transaction, a buy on Phoenix, and one that didn't buy this token", () => {
    const failed = { ...openTx, meta: { ...openTx.meta, err: { InstructionError: [6, { Custom: 0x6002 }] } } };
    expect(() => atomicHedgeOpen({ transaction: failed, fill: openFill, solPriceUsd: SOL_PRICE, spot: SOL_SPOT, leverage: 1 })).toThrow("failed on-chain");
    expect(() => atomicHedgeOpen({ transaction: openTx, fill: { ...openFill, baseDelta: 0.16 }, solPriceUsd: SOL_PRICE, spot: SOL_SPOT, leverage: 1 })).toThrow("didn't sell");
    expect(() => atomicHedgeOpen({ transaction: openTx, fill: openFill, solPriceUsd: SOL_PRICE, spot: { ...SOL_SPOT, spotMint: JUP }, leverage: 1 })).toThrow(
      "doesn't buy this market's token"
    );
  });
});

describe("atomicHedgeClose", () => {
  it("reads Phoenix's buy-back with the USDC withdrawn and the coins sold, with the network fee once", () => {
    expect(atomicHedgeClose({ transaction: closeTx, fill: buyFill, solPriceUsd: SOL_PRICE, spotMint: SOL_MINT })).toEqual({
      short: {
        signature: "CLOSE",
        wallet: WALLET,
        symbol: "SOL",
        tradedAt: CLOSED_AT,
        size: "0.16",
        priceUsd: 62.08,
        feesUsd: 0.003477 + 0.000005 * SOL_PRICE,
        networkFeeLamports: 5_000,
        usdcUnits: 9_800_000n,
      },
      sale: { signature: "CLOSE", wallet: WALLET, soldAt: CLOSED_AT, spotUnits: 161_500_645n, proceedsUnits: 10_019_070n, feesUsd: 0, networkFeeLamports: 0 },
    });
  });

  it("refuses a sell on Phoenix, and a transaction without the sale", () => {
    expect(() => atomicHedgeClose({ transaction: closeTx, fill: { ...buyFill, baseDelta: -0.16 }, solPriceUsd: SOL_PRICE, spotMint: SOL_MINT })).toThrow("didn't buy back");
    expect(() => atomicHedgeClose({ transaction: buyBackTx, fill: buyFill, solPriceUsd: SOL_PRICE, spotMint: SOL_MINT })).toThrow();
  });
});

describe("spotSaleFromTransaction", () => {
  it("reads Jupiter's USDC output and the native SOL that left the wallet beyond the fee", () => {
    expect(spotSaleFromTransaction(sellSolTx, SOL_MINT, SOL_PRICE)).toEqual({
      signature: "SELL",
      wallet: WALLET,
      soldAt: 1_796_900_010,
      spotUnits: 161_500_645n,
      proceedsUnits: 10_019_070n,
      feesUsd: 0.000005 * SOL_PRICE,
      networkFeeLamports: 5_000,
    });
  });

  it("reads an SPL token sale from the wallet's balance of its mint", () => {
    const sellJup = tx("JUPSELL", {
      logMessages: [jupiterReturn(9_950_000n)],
      preTokenBalances: [usdcOf(1_000_000), { mint: JUP, owner: WALLET, uiTokenAmount: { amount: "24390000" } }],
      postTokenBalances: [usdcOf(10_950_000), { mint: JUP, owner: WALLET, uiTokenAmount: { amount: "0" } }],
    });
    expect(spotSaleFromTransaction(sellJup, JUP, SOL_PRICE)).toMatchObject({ spotUnits: 24_390_000n, proceedsUnits: 9_950_000n });
  });

  it("refuses a swap whose output didn't reach the wallet as USDC", () => {
    expect(() => spotSaleFromTransaction(buySolTx, SOL_MINT, SOL_PRICE)).toThrow("doesn't sell this market's token");
  });
});

describe("withdrawalFromTransaction", () => {
  it("reads Phoenix's withdrawal and refuses a transaction without one", () => {
    expect(withdrawalFromTransaction(buyBackTx)).toEqual({ signature: "BUYBACK", wallet: WALLET, withdrawnUnits: 9_800_000n });
    expect(() => withdrawalFromTransaction(shortTx)).toThrow("no Phoenix withdrawal");
  });
});

describe("reservedMarginUnits", () => {
  it("is the short's notional at entry over its leverage, else the deposit", () => {
    const short = { size: "0.16", priceUsd: 61.95, usdcUnits: 3_000_000n };
    // 0.16 × $61.95 = $9.912
    expect(reservedMarginUnits(short, 1)).toBe(9_912_000n);
    expect(reservedMarginUnits(short, 2)).toBe(4_956_000n);
    expect(reservedMarginUnits(short, 3)).toBe(3_304_000n);
    expect(reservedMarginUnits(short, null)).toBe(3_000_000n);
  });
});

describe("hedges table", () => {
  let db: Client;
  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await migrateHedges(db);
  });
  afterEach(() => db.close());

  const opened: HedgeOpen = atomicHedgeOpen({ transaction: openTx, fill: openFill, solPriceUsd: SOL_PRICE, spot: SOL_SPOT, leverage: 1 });
  const closed = atomicHedgeClose({ transaction: closeTx, fill: buyFill, solPriceUsd: SOL_PRICE, spotMint: SOL_MINT });
  const sale: SpotSale = spotSaleFromTransaction(sellSolTx, SOL_MINT, SOL_PRICE);
  /** An earlier two-signature open whose short never landed: the coin alone. */
  const unhedged: HedgeOpen = {
    ...opened,
    signature: "BUY",
    state: "spotOnly",
    marginUnits: "0",
    shortSize: "0",
    shortEntryUsd: 0,
    feesUsd: 0.000007558 * SOL_PRICE,
    shortSignature: null,
  };

  it("records a one-transaction open once, open from the start", async () => {
    await saveHedgeOpen(db, opened);
    await saveHedgeOpen(db, opened);
    expect(await loadHedges(db, WALLET)).toEqual({ open: [opened], spotOnly: [], closing: [], closed: [], closes: [] });
    expect(await hedgeState(db, SIGNATURE)).toBe("open");
    expect(await walletsWithOpenHedges(db)).toEqual([WALLET]);
  });

  it("closes the market's hedges opened before the close in one write, once", async () => {
    const earlier = { ...opened, signature: "EARLIER", openedAt: opened.openedAt - 60 };
    const after = { ...opened, signature: "AFTER", openedAt: CLOSED_AT + 60 };
    const eth = { ...opened, signature: "ETH", symbol: "ETH" };
    for (const h of [opened, earlier, after, eth]) await saveHedgeOpen(db, h);
    expect(await saveHedgeClose(db, closed, null)).toBe("closed");
    expect(await saveHedgeClose(db, closed, null)).toBe("closed");
    const hedges = await loadHedges(db, WALLET);
    expect(hedges.open.map((h) => h.signature).sort()).toEqual(["AFTER", "ETH"]);
    expect(hedges.closed.map((h) => [h.signature, h.state, h.closeSignature])).toEqual([
      ["EARLIER", "closed", "CLOSE"],
      [SIGNATURE, "closed", "CLOSE"],
    ]);
    expect(hedges.closes).toEqual([
      {
        signature: "CLOSE",
        wallet: WALLET,
        symbol: "SOL",
        closedAt: CLOSED_AT,
        spotUnits: "161500645",
        spotProceedsUnits: "10019070",
        withdrawnUnits: "9800000",
        shortSize: "0.16",
        shortExitUsd: 62.08,
        feesUsd: closed.short.feesUsd,
        networkFeeLamports: 5_000,
        realisedFundingUsd: null,
        spotSignature: "CLOSE",
      },
    ]);
  });

  it("doesn't close a market without an open hedge", async () => {
    expect(await saveHedgeClose(db, closed, null)).toBeNull();
    await saveHedgeOpen(db, unhedged);
    expect(await saveHedgeClose(db, closed, null)).toBeNull();
    expect((await loadHedges(db, WALLET)).closes).toEqual([]);
  });

  it("fills in a close's funding once Phoenix has indexed it", async () => {
    await saveHedgeOpen(db, opened);
    await saveHedgeClose(db, closed, null);
    await setRealisedFunding(db, "CLOSE", 0.000112);
    expect((await loadHedges(db, WALLET)).closes[0].realisedFundingUsd).toBe(0.000112);
  });

  it("sells an earlier hedge's coin left without its short, with a close of its own and no short", async () => {
    await saveHedgeOpen(db, unhedged);
    expect((await loadHedges(db, WALLET)).spotOnly).toEqual([unhedged]);
    expect(await walletsWithOpenHedges(db)).toEqual([WALLET]);
    expect(await saveSpotSale(db, sale, "SOL")).toBe("soldBack");
    expect(await saveSpotSale(db, sale, "SOL")).toBe("soldBack");
    const hedges = await loadHedges(db, WALLET);
    expect(hedges).toMatchObject({ open: [], spotOnly: [], closing: [], closed: [{ ...unhedged, state: "soldBack", closeSignature: "SELL" }] });
    expect(hedges.closes).toEqual([
      {
        signature: "SELL",
        wallet: WALLET,
        symbol: "SOL",
        closedAt: CLOSED_AT + 10,
        spotUnits: "161500645",
        spotProceedsUnits: "10019070",
        withdrawnUnits: "0",
        shortSize: "0",
        shortExitUsd: 0,
        feesUsd: sale.feesUsd,
        networkFeeLamports: 5_000,
        realisedFundingUsd: 0,
        spotSignature: "SELL",
      },
    ]);
    expect(await walletsWithOpenHedges(db)).toEqual([]);
  });

  it("completes an earlier two-signature close whose coin wasn't sold yet", async () => {
    await saveHedgeOpen(db, { ...opened, state: "closing" });
    await db.batch([
      { sql: "UPDATE hedges SET close_signature = 'BUYBACK' WHERE signature = ?", args: [SIGNATURE] },
      {
        sql: `INSERT INTO hedge_closes (signature, wallet, symbol, closed_at, spot_units, spot_proceeds_units, withdrawn_units,
                short_size, short_exit_usd, fees_usd, network_fee_lamports, realised_funding_usd, spot_signature)
              VALUES ('BUYBACK', ?, 'SOL', ?, '0', '0', '9800000', '0.16', 62.08, 0.003787, 5000, NULL, NULL)`,
        args: [WALLET, CLOSED_AT],
      },
    ]);
    const closing = await loadHedges(db, WALLET);
    expect(closing.closing).toEqual([{ ...opened, state: "closing" }]);
    // Still holding the coin: the hourly snapshot keeps counting it.
    expect(await walletsWithOpenHedges(db)).toEqual([WALLET]);

    expect(await saveSpotSale(db, sale, "SOL")).toBe("closed");
    expect(await saveSpotSale(db, sale, "SOL")).toBe("closed");
    const done = await loadHedges(db, WALLET);
    expect(done).toMatchObject({ open: [], spotOnly: [], closing: [], closed: [{ ...opened, state: "closed", closeSignature: "BUYBACK" }] });
    expect(done.closes).toEqual([
      expect.objectContaining({
        signature: "BUYBACK",
        spotUnits: "161500645",
        spotProceedsUnits: "10019070",
        spotSignature: "SELL",
        feesUsd: expect.closeTo(0.003787 + sale.feesUsd, 12),
        networkFeeLamports: 10_000,
      }),
    ]);
    expect(await walletsWithOpenHedges(db)).toEqual([]);
  });

  it("reads hedges recorded before states as open or closed, each transaction both legs", async () => {
    const old = createClient({ url: ":memory:" });
    // The table as it was: no state or step-2 signatures, the efficient hedge's retired columns.
    await old.batch([
      `CREATE TABLE hedges (
        signature TEXT PRIMARY KEY, wallet TEXT NOT NULL, symbol TEXT NOT NULL, spot_mint TEXT NOT NULL, spot_decimals INTEGER NOT NULL,
        spot_units TEXT NOT NULL, spot_cost_units TEXT NOT NULL, margin_units TEXT NOT NULL, short_size TEXT NOT NULL,
        short_entry_usd REAL NOT NULL, fees_usd REAL NOT NULL, network_fee_lamports INTEGER NOT NULL, opened_at INTEGER NOT NULL, close_signature TEXT,
        margin TEXT NOT NULL DEFAULT 'usdc', stake_rate REAL, origin TEXT NOT NULL DEFAULT 'bought'
      )`,
      `CREATE TABLE hedge_closes (
        signature TEXT PRIMARY KEY, wallet TEXT NOT NULL, symbol TEXT NOT NULL, closed_at INTEGER NOT NULL, spot_units TEXT NOT NULL,
        spot_proceeds_units TEXT NOT NULL, withdrawn_units TEXT NOT NULL, short_size TEXT NOT NULL, short_exit_usd REAL NOT NULL,
        fees_usd REAL NOT NULL, network_fee_lamports INTEGER NOT NULL, realised_funding_usd REAL
      )`,
      {
        sql: "INSERT INTO hedges VALUES ('OLD-OPEN', ?, 'SOL', ?, 9, '161500645', '10000000', '10000000', '0.16', 61.95, 0.004, 7558, 100, NULL, 'usdc', NULL, 'bought')",
        args: [WALLET, SOL_MINT],
      },
      {
        sql: "INSERT INTO hedges VALUES ('OLD-CLOSED', ?, 'SOL', ?, 9, '161500645', '10000000', '10000000', '0.16', 61.95, 0.004, 7558, 50, 'OLD-CLOSE', 'usdc', NULL, 'bought')",
        args: [WALLET, SOL_MINT],
      },
      { sql: "INSERT INTO hedge_closes VALUES ('OLD-CLOSE', ?, 'SOL', 80, '161500645', '10019070', '9800000', '0.16', 62.08, 0.004, 9100, 0.0001)", args: [WALLET] },
    ]);
    await migrateHedges(old);
    await migrateHedges(old);
    const hedges = await loadHedges(old, WALLET);
    expect(hedges.open).toEqual([expect.objectContaining({ signature: "OLD-OPEN", state: "open", shortSignature: "OLD-OPEN", marginUnits: "10000000" })]);
    expect(hedges.closed).toEqual([expect.objectContaining({ signature: "OLD-CLOSED", state: "closed", shortSignature: "OLD-CLOSED", closeSignature: "OLD-CLOSE" })]);
    expect(hedges.closes).toEqual([expect.objectContaining({ signature: "OLD-CLOSE", spotSignature: "OLD-CLOSE" })]);
    expect(await walletsWithOpenHedges(old)).toEqual([WALLET]);
    // The old open hedge closes in one transaction like a new one.
    expect(await saveHedgeClose(old, closed, null)).toBe("closed");
    expect((await loadHedges(old, WALLET)).closed.map((h) => [h.signature, h.state])).toEqual([
      ["OLD-CLOSED", "closed"],
      ["OLD-OPEN", "closed"],
    ]);
    // And it still takes new hedges.
    await saveHedgeOpen(old, opened);
    expect((await loadHedges(old, WALLET)).open).toEqual([opened]);
    old.close();
  });

  it("stores hourly equity snapshots per wallet, oldest first", async () => {
    await saveSnapshot(db, WALLET, 7_200, 30.5);
    await saveSnapshot(db, WALLET, 3_600, 30.1);
    await saveSnapshot(db, WALLET, 7_200, 30.6);
    expect(await loadSnapshots(db, WALLET)).toEqual([
      { takenAt: 3_600, equityUsd: 30.1 },
      { takenAt: 7_200, equityUsd: 30.6 },
    ]);
  });
});
