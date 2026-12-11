import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import positions from "./__fixtures__/hedge/phoenix-positions.json";
import tradesHistory from "./__fixtures__/hedge/phoenix-trades-history.json";
import closeSimulation from "./__fixtures__/hedge/simulation-close-ok.json";
import openTx from "./__fixtures__/hedge/transaction-hedge-open-sol.json";
import {
  findClosedPositionFunding,
  findPhoenixFill,
  hedgeState,
  loadHedges,
  loadSnapshots,
  migrateHedges,
  reservedMarginUnits,
  saveHedgeOpen,
  saveShortClose,
  saveShortOpen,
  saveSnapshot,
  saveSpotSale,
  setRealisedFunding,
  shortCloseFromTransaction,
  shortOpenFromTransaction,
  spotBuyFromTransaction,
  spotOnlyHedge,
  spotSaleFromTransaction,
  walletsWithOpenHedges,
  withdrawalFromTransaction,
  type HedgeOpen,
  type ShortTrade,
  type SpotSale,
} from "./hedge-records";

// The first live hedge (9 Dec 2026), recorded when both legs were one
// transaction: 10 USDC → 0.161500645 SOL on Jupiter, then 10 USDC deposited
// and 0.16 SOL shorted on Phoenix at $61.95. Each step below is that
// transaction cut to the instructions the step sends.
const SIGNATURE = "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U";
const WALLET = "7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const SOL_PRICE = 62;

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

// Step 1: the swap. Jupiter unwraps the SOL into the wallet, so no wrapped SOL balance shows.
const buySolTx = tx(SIGNATURE, {
  fee: 7_558,
  logMessages: logs.slice(0, phoenixStart),
  preTokenBalances: [usdcOf(26_334_824)],
  postTokenBalances: [usdcOf(16_334_824)],
});
// Step 2: Phoenix's deposit and market order.
const SHORT_SIGNATURE = "SHORT";
const shortTx = tx(SHORT_SIGNATURE, { logMessages: logs.slice(phoenixStart) }, openTx.blockTime + 5);
const sellFill = { ...findPhoenixFill(tradesHistory, SIGNATURE)!, signature: SHORT_SIGNATURE };

// Closing: the recorded close simulation cut the same way (Jupiter sells 0.1615 SOL; Phoenix buys back and withdraws 9.8 USDC).
const closeLogs = closeSimulation.logs;
const closePhoenixStart = closeLogs.indexOf("Program EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih invoke [1]");
const buyBackTx = tx("BUYBACK", { logMessages: closeLogs.slice(closePhoenixStart) }, 1_796_900_000);
const buyFill = { signature: "BUYBACK", symbol: "SOL", baseDelta: 0.16, priceUsd: 62.08, feesUsd: 0.003477 };
const sellSolTx = tx(
  "SELL",
  {
    logMessages: closeLogs.slice(0, closePhoenixStart),
    preBalances: [1_000_000_000],
    postBalances: [1_000_000_000 - 161_500_645 - 5_000],
    preTokenBalances: [usdcOf(6_334_824)],
    postTokenBalances: [usdcOf(6_334_824 + 10_019_070)],
  },
  1_796_900_010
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

describe("spotBuyFromTransaction", () => {
  it("reads native SOL from Jupiter's output and the USDC spent", () => {
    expect(spotBuyFromTransaction(buySolTx, SOL_MINT, SOL_PRICE)).toEqual({
      signature: SIGNATURE,
      wallet: WALLET,
      boughtAt: 1_796_825_849,
      spotUnits: 161_500_645n,
      costUnits: 10_000_000n,
      feesUsd: 0.000007558 * SOL_PRICE,
      networkFeeLamports: 7_558,
    });
  });

  it("reads an SPL token from the wallet's balance of its mint", () => {
    const buyJup = tx("JUPBUY", {
      logMessages: [jupiterReturn(24_390_000n)],
      preTokenBalances: [usdcOf(20_000_000), { mint: JUP, owner: WALLET, uiTokenAmount: { amount: "1000000" } }],
      // Another owner's JUP (a pool's) doesn't count.
      postTokenBalances: [usdcOf(10_000_000), { mint: JUP, owner: WALLET, uiTokenAmount: { amount: "25390000" } }, { mint: JUP, owner: "pool", uiTokenAmount: { amount: "1" } }],
    });
    expect(spotBuyFromTransaction(buyJup, JUP, SOL_PRICE)).toMatchObject({ spotUnits: 24_390_000n, costUnits: 10_000_000n });
  });

  it("refuses a failed transaction, one without a swap, and one that didn't buy this token with USDC", () => {
    expect(() => spotBuyFromTransaction({ ...buySolTx, meta: { ...buySolTx.meta, err: { InstructionError: [3, { Custom: 6001 }] } } }, SOL_MINT, SOL_PRICE)).toThrow("failed on-chain");
    expect(() => spotBuyFromTransaction(shortTx, SOL_MINT, SOL_PRICE)).toThrow("no Jupiter swap");
    expect(() => spotBuyFromTransaction(buySolTx, JUP, SOL_PRICE)).toThrow("isn't a USDC buy");
  });
});

describe("shortOpenFromTransaction", () => {
  it("reads Phoenix's sell fill and the USDC deposited with it", () => {
    expect(shortOpenFromTransaction({ transaction: shortTx, fill: sellFill, solPriceUsd: SOL_PRICE })).toEqual({
      signature: SHORT_SIGNATURE,
      wallet: WALLET,
      symbol: "SOL",
      tradedAt: 1_796_825_854,
      size: "0.16",
      priceUsd: 61.95,
      feesUsd: 0.00347 + 0.000005 * SOL_PRICE,
      networkFeeLamports: 5_000,
      usdcUnits: 10_000_000n,
    });
  });

  it("reads no deposit when Phoenix's balance already covered the margin", () => {
    const noDeposit = tx(SHORT_SIGNATURE, { logMessages: logs.slice(phoenixStart).filter((l) => !l.includes("to global vault")) });
    expect(shortOpenFromTransaction({ transaction: noDeposit, fill: sellFill, solPriceUsd: SOL_PRICE }).usdcUnits).toBe(0n);
  });

  it("refuses a buy", () => {
    expect(() => shortOpenFromTransaction({ transaction: shortTx, fill: { ...sellFill, baseDelta: 0.16 }, solPriceUsd: SOL_PRICE })).toThrow("didn't sell");
  });
});

describe("shortCloseFromTransaction", () => {
  it("reads Phoenix's buy-back fill and the USDC withdrawn with it", () => {
    expect(shortCloseFromTransaction({ transaction: buyBackTx, fill: buyFill, solPriceUsd: SOL_PRICE })).toMatchObject({
      signature: "BUYBACK",
      symbol: "SOL",
      tradedAt: 1_796_900_000,
      size: "0.16",
      priceUsd: 62.08,
      feesUsd: 0.003477 + 0.000005 * SOL_PRICE,
      usdcUnits: 9_800_000n,
    });
    expect(() => shortCloseFromTransaction({ transaction: buyBackTx, fill: { ...buyFill, baseDelta: -0.16 }, solPriceUsd: SOL_PRICE })).toThrow("didn't buy back");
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
    expect(() => spotSaleFromTransaction(buySolTx, SOL_MINT, SOL_PRICE)).toThrow("isn't a sale");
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

  const bought = spotOnlyHedge(spotBuyFromTransaction(buySolTx, SOL_MINT, SOL_PRICE), { symbol: "sol", spotMint: SOL_MINT, spotDecimals: 9 });
  const short: ShortTrade = shortOpenFromTransaction({ transaction: shortTx, fill: sellFill, solPriceUsd: SOL_PRICE });
  const buyBack: ShortTrade = shortCloseFromTransaction({ transaction: buyBackTx, fill: buyFill, solPriceUsd: SOL_PRICE });
  const sale: SpotSale = spotSaleFromTransaction(sellSolTx, SOL_MINT, SOL_PRICE);
  const open: HedgeOpen = {
    ...bought,
    state: "open",
    marginUnits: "9912000",
    shortSize: "0.16",
    shortEntryUsd: 61.95,
    feesUsd: bought.feesUsd + short.feesUsd,
    networkFeeLamports: 7_558 + 5_000,
    shortSignature: SHORT_SIGNATURE,
  };

  it("records the buy as spot waiting for its short, once", async () => {
    expect(bought).toMatchObject({ symbol: "SOL", state: "spotOnly", spotUnits: "161500645", spotCostUnits: "10000000", marginUnits: "0", shortSize: "0", shortSignature: null });
    await saveHedgeOpen(db, bought);
    await saveHedgeOpen(db, bought);
    expect(await loadHedges(db, WALLET)).toEqual({ open: [], spotOnly: [bought], closing: [], closed: [], closes: [] });
    expect(await hedgeState(db, SIGNATURE)).toBe("spotOnly");
    expect(await walletsWithOpenHedges(db)).toEqual([WALLET]);
  });

  it("opens the oldest bought spot with the short, its margin and both steps' fees, once", async () => {
    const later = { ...bought, signature: "LATER", openedAt: bought.openedAt + 60 };
    await saveHedgeOpen(db, later);
    await saveHedgeOpen(db, bought);
    expect(await saveShortOpen(db, short, 9_912_000n)).toBe("open");
    expect(await saveShortOpen(db, short, 9_912_000n)).toBe("open");
    const hedges = await loadHedges(db, WALLET);
    expect(hedges.open).toEqual([{ ...open, feesUsd: expect.closeTo(open.feesUsd, 12) }]);
    expect(hedges.spotOnly).toEqual([later]);
  });

  it("refuses a short with no bought spot waiting for it", async () => {
    expect(await saveShortOpen(db, short, 9_912_000n)).toBeNull();
    await saveHedgeOpen(db, { ...bought, symbol: "ETH" });
    expect(await saveShortOpen(db, short, 9_912_000n)).toBeNull();
  });

  it("moves an open hedge to closing with the buy-back, then to closed with the sale", async () => {
    await saveHedgeOpen(db, open);
    expect(await saveShortClose(db, buyBack, null)).toBe("closing");
    expect(await saveShortClose(db, buyBack, null)).toBe("closing");
    const closing = await loadHedges(db, WALLET);
    expect(closing.closing).toEqual([{ ...open, state: "closing" }]);
    expect(closing.closes).toEqual([
      {
        signature: "BUYBACK",
        wallet: WALLET,
        symbol: "SOL",
        closedAt: 1_796_900_000,
        spotUnits: "0",
        spotProceedsUnits: "0",
        withdrawnUnits: "9800000",
        shortSize: "0.16",
        shortExitUsd: 62.08,
        feesUsd: buyBack.feesUsd,
        networkFeeLamports: 5_000,
        realisedFundingUsd: null,
        spotSignature: null,
      },
    ]);
    // Still holding the spot: the hourly snapshot keeps counting it.
    expect(await walletsWithOpenHedges(db)).toEqual([WALLET]);

    expect(await saveSpotSale(db, sale, "SOL")).toBe("closed");
    expect(await saveSpotSale(db, sale, "SOL")).toBe("closed");
    const closed = await loadHedges(db, WALLET);
    expect(closed).toMatchObject({ open: [], spotOnly: [], closing: [], closed: [{ ...open, state: "closed", closeSignature: "BUYBACK" }] });
    expect(closed.closes).toEqual([
      expect.objectContaining({
        spotUnits: "161500645",
        spotProceedsUnits: "10019070",
        spotSignature: "SELL",
        feesUsd: expect.closeTo(buyBack.feesUsd + sale.feesUsd, 12),
        networkFeeLamports: 10_000,
      }),
    ]);
    expect(await walletsWithOpenHedges(db)).toEqual([]);
  });

  it("doesn't close a market without an open hedge", async () => {
    await saveHedgeOpen(db, bought);
    expect(await saveShortClose(db, buyBack, null)).toBeNull();
    expect((await loadHedges(db, WALLET)).closes).toEqual([]);
  });

  it("sells spot back to USDC after a failed short, with a close of its own and no short", async () => {
    await saveHedgeOpen(db, bought);
    expect(await saveSpotSale(db, sale, "SOL")).toBe("soldBack");
    expect(await saveSpotSale(db, sale, "SOL")).toBe("soldBack");
    const hedges = await loadHedges(db, WALLET);
    expect(hedges).toMatchObject({ open: [], spotOnly: [], closing: [], closed: [{ ...bought, state: "soldBack", closeSignature: "SELL" }] });
    expect(hedges.closes).toEqual([
      {
        signature: "SELL",
        wallet: WALLET,
        symbol: "SOL",
        closedAt: 1_796_900_010,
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

  it("records no sale when nothing on that market waits to be sold", async () => {
    await saveHedgeOpen(db, open);
    expect(await saveSpotSale(db, sale, "SOL")).toBeNull();
    expect(await saveSpotSale(db, sale, "ETH")).toBeNull();
    expect((await loadHedges(db, WALLET)).closes).toEqual([]);
  });

  it("fills in a close's funding once Phoenix has indexed it", async () => {
    await saveHedgeOpen(db, open);
    await saveShortClose(db, buyBack, null);
    await setRealisedFunding(db, "BUYBACK", 0.000112);
    expect((await loadHedges(db, WALLET)).closes[0].realisedFundingUsd).toBe(0.000112);
  });

  it("reads hedges recorded before states as open or closed, each transaction both steps", async () => {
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
    // The old open hedge closes in two steps like a new one.
    expect(await saveShortClose(old, buyBack, null)).toBe("closing");
    expect(await saveSpotSale(old, sale, "SOL")).toBe("closed");
    expect((await loadHedges(old, WALLET)).closed.map((h) => [h.signature, h.state])).toEqual([
      ["OLD-CLOSED", "closed"],
      ["OLD-OPEN", "closed"],
    ]);
    // And it still takes new hedges.
    await saveHedgeOpen(old, bought);
    expect((await loadHedges(old, WALLET)).spotOnly).toEqual([bought]);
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
