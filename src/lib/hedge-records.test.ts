import { createClient, type Client } from "@libsql/client";
import { getBase58Decoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import efficientOpenJson from "./__fixtures__/hedge/efficient-open.json";
import holdJson from "./__fixtures__/hedge/hold-and-native.json";
import positions from "./__fixtures__/hedge/phoenix-positions.json";
import tradesHistory from "./__fixtures__/hedge/phoenix-trades-history.json";
import closeSimulation from "./__fixtures__/hedge/simulation-close-ok.json";
import openTx from "./__fixtures__/hedge/transaction-hedge-open-sol.json";
import {
  openedSpot,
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
  margin: "usdc",
  origin: "bought",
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
  stakeRate: null,
};

// An efficient open in a transaction's shape, from the simulated $10 JitoSOL hedge
// (efficient-open.json): 10 USDC → 0.126885578 JitoSOL paid into Phoenix custody, 2 USDC top-up.
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const CUSTODY_OWNER = efficientOpenJson.sink.before.find((ix) => ix.programAddress.startsWith("AToken"))!.accounts[2].address;
const jupiterReturn = (units: bigint) => {
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(units);
  return `Program return: JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 ${data.toString("base64")}`;
};
const efficientOpenTx = {
  blockTime: 1_796_910_000,
  meta: {
    err: null,
    fee: 7_000,
    logMessages: [jupiterReturn(126_885_578n), "Program log: Phoenix Eternal: SyncSpot", "Program log: Transferring 2000000 tokens to global vault"],
    preTokenBalances: [{ mint: USDC, owner: WALLET, uiTokenAmount: { amount: "14070406" } }],
    postTokenBalances: [
      { mint: USDC, owner: WALLET, uiTokenAmount: { amount: "2070406" } },
      { mint: JITOSOL, owner: CUSTODY_OWNER, uiTokenAmount: { amount: "126885578" } },
    ],
  },
  transaction: { signatures: ["EFFICIENT"], message: { accountKeys: [WALLET] } },
};
const efficientFill = { signature: "EFFICIENT", symbol: "SOL", baseDelta: -0.17, priceUsd: 59.98, feesUsd: 0.00357 };
// Native SOL goes to the wallet's Phoenix trader account with a System Program transfer (accounts: wallet, trader account).
const TRADER_ACCOUNT = holdJson.nativeSink.destination;
const SYSTEM = "11111111111111111111111111111111";
const NVDAX = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const solTransferIx = (lamports: bigint) => {
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2, 0);
  data.writeBigUInt64LE(lamports, 4);
  return { programIdIndex: 2, accounts: [0, 1], data: getBase58Decoder().decode(data) };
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
  const accounts = { custodyOwner: CUSTODY_OWNER, traderAccount: TRADER_ACCOUNT };

  it("reads both legs of the hedge from the transaction and its Phoenix fill", () => {
    const fill = findPhoenixFill(tradesHistory, SIGNATURE)!;
    const opened = openedSpot(openTx, accounts);
    expect(opened).toEqual({ via: "swap", units: 161_500_645n });
    expect(hedgeOpenFromTransaction({ transaction: openTx, fill, spotMint: SOL_MINT, spotDecimals: 9, solPriceUsd: 62, opened })).toEqual(open);
  });

  it("refuses a transaction that failed, or one that shows no spot at all", () => {
    const failed = { ...openTx, meta: { ...openTx.meta, err: { InstructionError: [8, { Custom: 24578 }] } } };
    expect(() => openedSpot(failed, accounts)).toThrow("failed on-chain");
    const noSwap = { ...openTx, meta: { ...openTx.meta, logMessages: openTx.meta.logMessages.filter((l) => !l.startsWith("Program return: JUP6")) } };
    expect(() => openedSpot(noSwap, accounts)).toThrow("no Jupiter swap");
  });

  it("records an efficient hedge: the JitoSOL that reached Phoenix custody, the top-up and the stake-pool rate", () => {
    const opened = openedSpot(efficientOpenTx, accounts);
    expect(opened).toEqual({ via: "custody", mint: JITOSOL, units: 126_885_578n });
    const marginToken = { symbol: "JitoSOL", stakeRate: 1.3159689 };
    expect(
      hedgeOpenFromTransaction({ transaction: efficientOpenTx, fill: efficientFill, spotMint: JITOSOL, spotDecimals: 9, solPriceUsd: 60, opened, marginToken })
    ).toEqual({
      signature: "EFFICIENT",
      wallet: WALLET,
      symbol: "SOL",
      margin: "JitoSOL",
      origin: "bought",
      spotMint: JITOSOL,
      spotDecimals: 9,
      spotUnits: "126885578",
      // 12 USDC left the wallet: 10 for the swap, 2 for the top-up.
      spotCostUnits: "10000000",
      marginUnits: "2000000",
      shortSize: "0.17",
      shortEntryUsd: 59.98,
      feesUsd: 0.00357 + 0.000007 * 60,
      networkFeeLamports: 7_000,
      openedAt: 1_796_910_000,
      stakeRate: 1.3159689,
    });
  });

  it("records native SOL bought as margin: the lamports moved to the trader account, at their share of the swap's cost", () => {
    // Jupiter returned 0.1691 SOL; the wallet moved the guaranteed 0.1674 SOL to Phoenix.
    const tx = {
      ...efficientOpenTx,
      meta: { ...efficientOpenTx.meta, logMessages: [jupiterReturn(169_100_000n), "Program log: Transferring 2000000 tokens to global vault"], postTokenBalances: [efficientOpenTx.meta.postTokenBalances[0]] },
      transaction: { ...efficientOpenTx.transaction, message: { accountKeys: [WALLET, TRADER_ACCOUNT, SYSTEM], instructions: [solTransferIx(167_400_000n)] } },
    };
    const opened = openedSpot(tx, accounts);
    expect(opened).toEqual({ via: "native", units: 167_400_000n });
    const marginToken = { symbol: "SOL", stakeRate: null };
    expect(hedgeOpenFromTransaction({ transaction: tx, fill: efficientFill, spotMint: SOL_MINT, spotDecimals: 9, solPriceUsd: 60, opened, marginToken })).toMatchObject({
      margin: "SOL",
      origin: "bought",
      spotUnits: "167400000",
      // 10 USDC × 167.4 ÷ 169.1
      spotCostUnits: "9899467",
      marginUnits: "2000000",
      stakeRate: null,
    });
  });

  it("records held SOL moved into Phoenix at its value when hedged, with no swap", () => {
    const tx = {
      ...efficientOpenTx,
      meta: { ...efficientOpenTx.meta, logMessages: ["Program log: Phoenix Eternal: SyncNative", "Program log: Transferring 355080 tokens to global vault"], postTokenBalances: [] },
      transaction: { ...efficientOpenTx.transaction, message: { accountKeys: [WALLET, TRADER_ACCOUNT, SYSTEM], instructions: [solTransferIx(30_000_000n)] } },
    };
    const opened = openedSpot(tx, accounts);
    expect(opened).toEqual({ via: "native", units: 30_000_000n });
    expect(() => hedgeOpenFromTransaction({ transaction: tx, fill: efficientFill, spotMint: SOL_MINT, spotDecimals: 9, solPriceUsd: 60, opened })).toThrow(
      "value when hedged"
    );
    const held = hedgeOpenFromTransaction({
      transaction: tx,
      fill: { ...efficientFill, baseDelta: -0.03 },
      spotMint: SOL_MINT,
      spotDecimals: 9,
      solPriceUsd: 60,
      opened,
      marginToken: { symbol: "SOL", stakeRate: null },
      heldValueUsd: 1.7754,
    });
    expect(held).toMatchObject({ origin: "held", margin: "SOL", spotUnits: "30000000", spotCostUnits: "1775400", marginUnits: "355080", shortSize: "0.03" });
  });

  it("records kept xStocks from FundFlow's memo, the tokens staying in the wallet", () => {
    const tx = {
      ...efficientOpenTx,
      meta: {
        ...efficientOpenTx.meta,
        logMessages: [`Program log: Memo (len 65): "fundflow:hold ${NVDAX} 3840243"`, "Program log: Transferring 4950115 tokens to global vault"],
        postTokenBalances: [],
      },
    };
    const opened = openedSpot(tx, accounts);
    expect(opened).toEqual({ via: "memo", mint: NVDAX, units: 3_840_243n });
    const kept = hedgeOpenFromTransaction({ transaction: tx, fill: { ...efficientFill, symbol: "NVDA", baseDelta: -0.038 }, spotMint: NVDAX, spotDecimals: 8, solPriceUsd: 60, opened, heldValueUsd: 4.950115 });
    expect(kept).toMatchObject({ symbol: "NVDA", margin: "usdc", origin: "held", spotUnits: "3840243", spotCostUnits: "4950115", marginUnits: "4950115", stakeRate: null });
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

  it("reads an efficient close's USDC withdrawal from the wallet's USDC beyond the JitoSOL sale", () => {
    const efficientClose = {
      blockTime: 1_796_990_000,
      meta: {
        err: null,
        fee: 8_000,
        logMessages: [jupiterReturn(9_977_791n)],
        preTokenBalances: [{ mint: USDC, owner: WALLET, uiTokenAmount: { amount: "2070406" } }],
        postTokenBalances: [{ mint: USDC, owner: WALLET, uiTokenAmount: { amount: String(2_070_406 + 9_977_791 + 1_894_447) } }],
      },
      transaction: { signatures: ["EFFICIENT-CLOSE"], message: { accountKeys: [WALLET] } },
    };
    const buyBack = { signature: "EFFICIENT-CLOSE", symbol: "SOL", baseDelta: 0.17, priceUsd: 60.01, feesUsd: 0.00357 };
    expect(
      hedgeCloseFromTransaction({ transaction: efficientClose, fill: buyBack, spotUnits: "126625989", realisedFundingUsd: null, solPriceUsd: 60, fromBalances: true })
    ).toMatchObject({ spotUnits: "126625989", spotProceedsUnits: "9977791", withdrawnUnits: "1894447" });
  });

  it("reads a held hedge's close: nothing sold, the USDC withdrawn", () => {
    const heldClose = {
      blockTime: 1_796_990_000,
      meta: {
        err: null,
        fee: 8_000,
        logMessages: ["Program log: Withdraw request processed successfully: 335485"],
        preTokenBalances: [{ mint: USDC, owner: WALLET, uiTokenAmount: { amount: "2070406" } }],
        postTokenBalances: [{ mint: USDC, owner: WALLET, uiTokenAmount: { amount: String(2_070_406 + 335_485) } }],
      },
      transaction: { signatures: ["HELD-CLOSE"], message: { accountKeys: [WALLET] } },
    };
    const buyBack = { signature: "HELD-CLOSE", symbol: "SOL", baseDelta: 0.03, priceUsd: 60.01, feesUsd: 0.0006 };
    for (const fromBalances of [true, false]) {
      expect(
        hedgeCloseFromTransaction({ transaction: heldClose, fill: buyBack, spotUnits: "30000000", realisedFundingUsd: null, solPriceUsd: 60, fromBalances })
      ).toMatchObject({ spotProceedsUnits: "0", withdrawnUnits: "335485" });
    }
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

  it("stores an efficient hedge's margin token, stake-pool rate and whether its tokens were held", async () => {
    const efficient: HedgeOpen = { ...open, signature: "EFFICIENT", margin: "JitoSOL", origin: "held", spotUnits: "126885578", stakeRate: 1.3159689 };
    await saveHedgeOpen(db, efficient);
    expect((await loadHedges(db, WALLET)).open).toEqual([efficient]);
  });

  it("adds the efficient hedge's columns to a table created before them, reading old hedges as standard", async () => {
    const old = createClient({ url: ":memory:" });
    await old.execute(`CREATE TABLE hedges (
      signature TEXT PRIMARY KEY, wallet TEXT NOT NULL, symbol TEXT NOT NULL, spot_mint TEXT NOT NULL, spot_decimals INTEGER NOT NULL,
      spot_units TEXT NOT NULL, spot_cost_units TEXT NOT NULL, margin_units TEXT NOT NULL, short_size TEXT NOT NULL,
      short_entry_usd REAL NOT NULL, fees_usd REAL NOT NULL, network_fee_lamports INTEGER NOT NULL, opened_at INTEGER NOT NULL, close_signature TEXT
    )`);
    await old.execute({
      sql: "INSERT INTO hedges VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
      args: [SIGNATURE, WALLET, "SOL", SOL_MINT, 9, "161500645", "10000000", "10000000", "0.16", 61.95, open.feesUsd, 7_558, 1_796_825_849],
    });
    await migrateHedges(old);
    await migrateHedges(old);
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
