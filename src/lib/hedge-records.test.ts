import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import positions from "./__fixtures__/hedge/phoenix-positions.json";
import tradesHistory from "./__fixtures__/hedge/phoenix-trades-history.json";
import closeSimulation from "./__fixtures__/hedge/simulation-close-ok.json";
import openTx from "./__fixtures__/hedge/transaction-hedge-open-sol.json";
import {
  findClosedPositionFunding,
  findPhoenixFill,
  hedgeCloseFromTransaction,
  hedgeOpenFromTransaction,
  loadHedges,
  loadSnapshots,
  migrateHedges,
  saveHedgeClose,
  saveHedgeOpen,
  saveSnapshot,
  setRealisedFunding,
  walletsWithOpenHedges,
  type HedgeClose,
  type HedgeOpen,
} from "./hedge-records";

// The first live one-click hedge (9 Dec 2026): 10 USDC → 0.161500645 SOL on Jupiter,
// 10 USDC deposited and 0.16 SOL shorted on Phoenix at $61.95.
const SIGNATURE = "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U";
const WALLET = "7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97";
const SOL_MINT = "So11111111111111111111111111111111111111112";

const open: HedgeOpen = {
  signature: SIGNATURE,
  wallet: WALLET,
  symbol: "SOL",
  spotMint: SOL_MINT,
  spotDecimals: 9,
  spotUnits: "161500645",
  spotCostUnits: "10000000",
  marginUnits: "10000000",
  shortSize: "0.16",
  shortEntryUsd: 61.95,
  // Phoenix's $0.00347 taker fee + 7,558 lamports at $62
  feesUsd: 0.00347 + 0.000007558 * 62,
  networkFeeLamports: 7_558,
  openedAt: 1_796_825_849,
};

describe("findPhoenixFill", () => {
  it("finds the hedge's own fill in Phoenix's trade history", () => {
    expect(findPhoenixFill(tradesHistory, SIGNATURE)).toEqual({
      signature: SIGNATURE,
      symbol: "SOL",
      baseDelta: -0.16,
      priceUsd: 61.95,
      feesUsd: 0.00347,
    });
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

describe("hedgeOpenFromTransaction", () => {
  it("reads both legs of the hedge from the transaction and its Phoenix fill", () => {
    const fill = findPhoenixFill(tradesHistory, SIGNATURE)!;
    expect(hedgeOpenFromTransaction({ transaction: openTx, fill, spotMint: SOL_MINT, spotDecimals: 9, solPriceUsd: 62 })).toEqual(open);
  });

  it("refuses a transaction that failed, or one without a Jupiter swap", () => {
    const fill = findPhoenixFill(tradesHistory, SIGNATURE)!;
    const read = (transaction: unknown) => () => hedgeOpenFromTransaction({ transaction, fill, spotMint: SOL_MINT, spotDecimals: 9, solPriceUsd: 62 });
    const failed = { ...openTx, meta: { ...openTx.meta, err: { InstructionError: [8, { Custom: 24578 }] } } };
    expect(read(failed)).toThrow("failed on-chain");
    const noSwap = { ...openTx, meta: { ...openTx.meta, logMessages: openTx.meta.logMessages.filter((l) => !l.startsWith("Program return: JUP6")) } };
    expect(read(noSwap)).toThrow("no Jupiter swap");
  });
});

describe("hedgeCloseFromTransaction", () => {
  // The recorded simulation of closing this hedge (Jupiter 0.1615 SOL → USDC,
  // reduce-only buy, 9.8 USDC withdrawn), in a transaction's shape.
  const closeTx = {
    blockTime: 1_796_900_000,
    meta: { err: null, fee: 9_100, logMessages: closeSimulation.logs },
    transaction: { signatures: ["CLOSE"], message: { accountKeys: [WALLET] } },
  };
  const fill = { signature: "CLOSE", symbol: "SOL", baseDelta: 0.16, priceUsd: 62.08, feesUsd: 0.003477 };

  it("reads the spot proceeds, the withdrawal and the buy-back", () => {
    expect(
      hedgeCloseFromTransaction({ transaction: closeTx, fill, spotUnits: "161500645", realisedFundingUsd: 0.0123, solPriceUsd: 62 })
    ).toEqual({
      signature: "CLOSE",
      wallet: WALLET,
      symbol: "SOL",
      closedAt: 1_796_900_000,
      spotUnits: "161500645",
      spotProceedsUnits: "10019070",
      withdrawnUnits: "9800000",
      shortSize: "0.16",
      shortExitUsd: 62.08,
      feesUsd: 0.003477 + 0.0000091 * 62,
      networkFeeLamports: 9_100,
      realisedFundingUsd: 0.0123,
    });
  });
});

describe("hedges table", () => {
  let db: Client;
  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await migrateHedges(db);
  });
  afterEach(() => db.close());

  const close: HedgeClose = {
    signature: "CLOSE",
    wallet: WALLET,
    symbol: "SOL",
    closedAt: 1_796_900_000,
    spotUnits: "161500645",
    spotProceedsUnits: "10019070",
    withdrawnUnits: "9800000",
    shortSize: "0.16",
    shortExitUsd: 62.08,
    feesUsd: 0.004,
    networkFeeLamports: 9_100,
    realisedFundingUsd: 0.0123,
  };

  it("keeps one row per hedge, saved twice or not", async () => {
    await saveHedgeOpen(db, open);
    await saveHedgeOpen(db, open);
    expect(await loadHedges(db, WALLET)).toEqual({ open: [open], closed: [], closes: [] });
    expect(await walletsWithOpenHedges(db)).toEqual([WALLET]);
  });

  it("saves into a table that still has the retired margin, stake-rate and origin columns", async () => {
    const old = createClient({ url: ":memory:" });
    await old.execute(`CREATE TABLE hedges (
      signature TEXT PRIMARY KEY, wallet TEXT NOT NULL, symbol TEXT NOT NULL, spot_mint TEXT NOT NULL, spot_decimals INTEGER NOT NULL,
      spot_units TEXT NOT NULL, spot_cost_units TEXT NOT NULL, margin_units TEXT NOT NULL, short_size TEXT NOT NULL,
      short_entry_usd REAL NOT NULL, fees_usd REAL NOT NULL, network_fee_lamports INTEGER NOT NULL, opened_at INTEGER NOT NULL, close_signature TEXT,
      margin TEXT NOT NULL DEFAULT 'usdc', stake_rate REAL, origin TEXT NOT NULL DEFAULT 'bought'
    )`);
    await migrateHedges(old);
    await saveHedgeOpen(old, open);
    expect((await loadHedges(old, WALLET)).open).toEqual([open]);
    old.close();
  });

  it("closes every open hedge of that market with the close", async () => {
    await saveHedgeOpen(db, open);
    await saveHedgeClose(db, close);
    expect(await loadHedges(db, WALLET)).toEqual({ open: [], closed: [{ ...open, closeSignature: "CLOSE" }], closes: [close] });
    expect(await walletsWithOpenHedges(db)).toEqual([]);
  });

  it("fills in a close's funding once Phoenix has indexed it", async () => {
    await saveHedgeOpen(db, open);
    await saveHedgeClose(db, { ...close, realisedFundingUsd: null });
    await setRealisedFunding(db, "CLOSE", 0.000112);
    expect((await loadHedges(db, WALLET)).closes).toEqual([{ ...close, realisedFundingUsd: 0.000112 }]);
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
