import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PerpTicker } from "./coingecko";
import {
  intervalFor,
  intervalKey,
  loadFundingIntervals,
  migrateFundingIntervals,
  NO_INTERVALS,
  saveFundingIntervals,
  withFundingIntervals,
  type StoredIntervals,
} from "./funding-intervals";
import { venueById, type Venue, type VenueId } from "./venues";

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

const venue = (id: VenueId): Venue => {
  const v = venueById(id);
  if (!v) throw new Error(id);
  return v;
};

describe("stored funding intervals", () => {
  let db: Client;
  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await migrateFundingIntervals(db);
  });
  afterEach(() => db.close());

  it("replaces a venue's markets with each read, keeping per-market fees", async () => {
    await saveFundingIntervals(db, "mxc_futures", { BTC_USDT: { hours: 8, takerFeeBps: 1 }, OLD_USDT: { hours: 4, takerFeeBps: 2 } }, 100);
    await saveFundingIntervals(db, "mxc_futures", { BTC_USDT: { hours: 4, takerFeeBps: 1 } }, 200);
    await saveFundingIntervals(db, "bybit", { BTCUSDT: { hours: 8 } }, 200);
    const stored = await loadFundingIntervals(db);
    expect(stored.markets).toEqual({
      [intervalKey("mxc_futures", "BTC_USDT")]: { hours: 4, takerFeeBps: 1 },
      [intervalKey("bybit", "BTCUSDT")]: { hours: 8 },
    });
    expect([...stored.venues].sort()).toEqual(["bybit", "mxc_futures"]);
  });

  it("adds the fee column to a table from before per-market fees, idempotently", async () => {
    const old = createClient({ url: ":memory:" });
    await old.execute(
      "CREATE TABLE funding_intervals (venue_id TEXT NOT NULL, symbol TEXT NOT NULL, interval_hours REAL NOT NULL, checked_at INTEGER NOT NULL, PRIMARY KEY (venue_id, symbol))"
    );
    await old.execute("INSERT INTO funding_intervals VALUES ('phoenix', 'SOL', 1, 1)");
    await migrateFundingIntervals(old);
    await migrateFundingIntervals(old);
    expect((await loadFundingIntervals(old)).markets).toEqual({ [intervalKey("phoenix", "SOL")]: { hours: 1 } });
    old.close();
  });
});

describe("intervalFor", () => {
  const stored: StoredIntervals = {
    markets: {
      [intervalKey("bybit", "SOLUSDT")]: { hours: 4 },
      [intervalKey("mxc_futures", "BTC_USDT")]: { hours: 8, takerFeeBps: 1 },
      [intervalKey("aster", "BTCUSDT")]: { hours: 4 },
      [intervalKey("phoenix", "kBONK")]: { hours: 1, takerFeeBps: 3.5 },
    },
    venues: new Set(["bybit", "mxc_futures", "aster", "phoenix", "binance_futures"]),
  };

  it("uses the venue's interval where it has one", () => {
    expect(intervalFor(venue("hyperliquid"), "BTC-USD", NO_INTERVALS)).toEqual({ hours: 1, takerFeeBps: 4.5 });
    expect(intervalFor(venue("bitfinex_futures"), "BTCF0:USTF0", NO_INTERVALS)).toEqual({ hours: 8, takerFeeBps: 0 });
  });

  it("uses each market's stored interval and fee where the venue sets them per market", () => {
    expect(intervalFor(venue("bybit"), "SOLUSDT", stored)).toEqual({ hours: 4, takerFeeBps: 5.5 });
    expect(intervalFor(venue("mxc_futures"), "BTC_USDT", stored)).toEqual({ hours: 8, takerFeeBps: 1 });
    // CoinGecko upper-cases Phoenix's kBONK.
    expect(intervalFor(venue("phoenix"), "KBONK", stored)).toEqual({ hours: 1, takerFeeBps: 3.5 });
    // Aster's API drops CoinGecko's hyphen.
    expect(intervalFor(venue("aster"), "BTC-USDT", stored)).toEqual({ hours: 4, takerFeeBps: 4 });
  });

  it("applies Binance's 8h default only once its list has been read", () => {
    expect(intervalFor(venue("binance_futures"), "BTCUSDT", stored)).toEqual({ hours: 8, takerFeeBps: 5 });
    expect(intervalFor(venue("binance_futures"), "BTCUSDT", NO_INTERVALS)).toBeNull();
  });

  it("leaves a market unranked when its interval or fee isn't verified", () => {
    // Bybit lists no ETHUSDT interval here and has no default.
    expect(intervalFor(venue("bybit"), "ETHUSDT", stored)).toBeNull();
    // Hyperliquid's third-party markets add a deployer fee FundFlow can't verify.
    expect(intervalFor(venue("hyperliquid"), "XYZ:AAPL-USD", NO_INTERVALS)).toBeNull();
  });

  it("drops tickers without a verified interval instead of assuming one", () => {
    const out = withFundingIntervals([ticker("bybit", "SOLUSDT"), ticker("bybit", "ETHUSDT"), ticker("pacifica", "SOL-PERP_USDC")], stored);
    expect(out.map((t) => [t.symbol, t.fundingIntervalHours, t.takerFeeBps])).toEqual([
      ["SOLUSDT", 4, 5.5],
      ["SOL-PERP_USDC", 1, 4],
    ]);
  });
});
