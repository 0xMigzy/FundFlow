import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PerpTicker } from "./coingecko";
import {
  loadFundingIntervals,
  migrateFundingIntervals,
  parsePhoenixFundingIntervals,
  saveFundingIntervals,
  withFundingIntervals,
} from "./funding-intervals";
import { historyKey } from "./venues";

function ticker(venueId: string, symbol: string): PerpTicker {
  return {
    venueId,
    symbol,
    indexId: symbol,
    coinId: null,
    rwaId: null,
    fundingRatePercent: 0.001,
    spreadPercent: null,
    openInterestUsd: 0,
    volume24hUsd: 0,
    priceUsd: null,
  };
}

describe("parsePhoenixFundingIntervals", () => {
  // Shaped like GET https://perp-api.phoenix.trade/exchange/markets (9 Dec 2026), trimmed.
  it("reads each market's funding interval in hours", () => {
    const json = [
      { symbol: "TSLA", fundingIntervalSeconds: 3600, fundingPeriodSeconds: 28800, takerFee: 0.00035 },
      { symbol: "GOLD", fundingIntervalSeconds: 28800, fundingPeriodSeconds: 28800 },
      { symbol: "HALF", fundingIntervalSeconds: 1800, fundingPeriodSeconds: 28800 },
    ];
    expect(parsePhoenixFundingIntervals(json)).toEqual({ TSLA: 1, GOLD: 8, HALF: 0.5 });
  });

  it("skips markets without a usable interval", () => {
    const json = [
      { symbol: "ZERO", fundingIntervalSeconds: 0 },
      { symbol: "NEG", fundingIntervalSeconds: -3600 },
      { symbol: "SOL", fundingIntervalSeconds: 3600 },
    ];
    expect(parsePhoenixFundingIntervals(json)).toEqual({ SOL: 1 });
  });

  it("rejects a response that isn't a market list", () => {
    expect(() => parsePhoenixFundingIntervals({ markets: "nope" })).toThrow();
  });
});

describe("stored funding intervals", () => {
  let db: Client;
  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await migrateFundingIntervals(db);
  });
  afterEach(() => db.close());

  it("keeps one interval per market, the latest check replacing the last", async () => {
    await saveFundingIntervals(db, "phoenix", { TSLA: 1, GOLD: 1 }, 100);
    await saveFundingIntervals(db, "phoenix", { GOLD: 8 }, 200);
    expect(await loadFundingIntervals(db)).toEqual({
      [historyKey("phoenix", "TSLA")]: 1,
      [historyKey("phoenix", "GOLD")]: 8,
    });
  });

  it("migrates idempotently", async () => {
    await migrateFundingIntervals(db);
    expect(await loadFundingIntervals(db)).toEqual({});
  });
});

describe("withFundingIntervals", () => {
  const stored = { [historyKey("phoenix", "GOLD")]: 8, [historyKey("phoenix", "SOL")]: 1 };

  it("gives each Phoenix market its own stored interval", () => {
    const out = withFundingIntervals([ticker("phoenix", "GOLD"), ticker("phoenix", "SOL")], stored);
    expect(out.map((t) => [t.symbol, t.fundingIntervalHours])).toEqual([
      ["GOLD", 8],
      ["SOL", 1],
    ]);
  });

  it("leaves out a Phoenix market whose interval isn't known yet", () => {
    expect(withFundingIntervals([ticker("phoenix", "TSLA")], stored)).toEqual([]);
  });

  it("uses the venue's interval for Pacifica and BULK, and drops other venues", () => {
    const out = withFundingIntervals(
      [ticker("pacifica", "SOL-PERP_USDC"), ticker("bulk", "SOL-USD"), ticker("binance_futures", "SOLUSDT")],
      {}
    );
    expect(out.map((t) => [t.venueId, t.fundingIntervalHours])).toEqual([
      ["pacifica", 1],
      ["bulk", 1],
    ]);
  });

  it("matches Phoenix's symbol case to CoinGecko's (kBONK is KBONK on CoinGecko)", async () => {
    const db = createClient({ url: ":memory:" });
    await migrateFundingIntervals(db);
    await saveFundingIntervals(db, "phoenix", parsePhoenixFundingIntervals([{ symbol: "kBONK", fundingIntervalSeconds: 3600 }]), 1);
    const out = withFundingIntervals([ticker("phoenix", "KBONK")], await loadFundingIntervals(db));
    expect(out.map((t) => [t.symbol, t.fundingIntervalHours])).toEqual([["KBONK", 1]]);
    db.close();
  });
});
