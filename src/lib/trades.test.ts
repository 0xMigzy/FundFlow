import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import confirmedTx from "./__fixtures__/hedge/transaction-confirmed.json";
import failedTx from "./__fixtures__/hedge/transaction-failed.json";
import { loadTrades, migrateTrades, saveTrade, tradeFromTransaction } from "./trades";

// getTransaction (json, v0), recorded for a Phoenix trade that landed and one that failed.
describe("tradeFromTransaction", () => {
  it("reads the signer's wallet and a landed status", () => {
    expect(tradeFromTransaction(confirmedTx)).toEqual({
      signature: confirmedTx.transaction.signatures[0],
      wallet: confirmedTx.transaction.message.accountKeys[0],
      status: "confirmed",
      blockTime: confirmedTx.blockTime,
    });
  });

  it("records a transaction that failed on-chain as failed", () => {
    expect(tradeFromTransaction(failedTx)?.status).toBe("failed");
  });

  it("refuses a transaction that doesn't touch Phoenix", () => {
    const other = structuredClone(confirmedTx);
    other.transaction.message.accountKeys = other.transaction.message.accountKeys.filter(
      (k) => k !== "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"
    );
    expect(tradeFromTransaction(other)).toBeNull();
  });

  it("refuses a signature the RPC doesn't know", () => {
    expect(tradeFromTransaction(null)).toBeNull();
  });
});

describe("trades table", () => {
  let db: Client;
  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await migrateTrades(db);
  });
  afterEach(() => db.close());

  it("keeps one row per signature with the hedge it opened", async () => {
    const trade = tradeFromTransaction(confirmedTx)!;
    await saveTrade(db, { ...trade, venueId: "phoenix", symbol: "SOL", sizeUsd: 10 }, 1_796_820_000);
    await saveTrade(db, { ...trade, venueId: "phoenix", symbol: "SOL", sizeUsd: 10 }, 1_796_820_001);
    expect(await loadTrades(db, trade.wallet)).toEqual([
      {
        signature: trade.signature,
        wallet: trade.wallet,
        venueId: "phoenix",
        symbol: "SOL",
        sizeUsd: 10,
        status: "confirmed",
        createdAt: 1_796_820_000,
      },
    ]);
  });
});
