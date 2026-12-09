import { describe, expect, it } from "vitest";

import { assetKeyFor, baseSymbolCandidates, normalizeBaseSymbol, rwaIdsBySymbol } from "./asset-match";

// index_id values from CoinGecko /derivatives, 9 Dec 2026.
describe("normalizeBaseSymbol", () => {
  it("reads each venue's stock perp as the plain ticker", () => {
    expect(normalizeBaseSymbol("AAPL.US")).toBe("AAPL"); // Backpack AAPL.US_USDC_PERP
    expect(normalizeBaseSymbol("XYZ:AAPL")).toBe("AAPL"); // Hyperliquid XYZ:AAPL-USD
    expect(normalizeBaseSymbol("io:aapl")).toBe("AAPL");
    expect(normalizeBaseSymbol("AAPLSTOCK")).toBe("AAPL"); // MEXC AAPLSTOCK_USDT
    expect(normalizeBaseSymbol("AAPL_24_5")).toBe("AAPL"); // Extended AAPL_24_5-USD
    expect(normalizeBaseSymbol("AAPL")).toBe("AAPL");
  });

  it("leaves coins and names that merely contain the suffixes alone", () => {
    expect(normalizeBaseSymbol("STOCK")).toBe("STOCK");
    expect(normalizeBaseSymbol("BTC")).toBe("BTC");
    expect(normalizeBaseSymbol("TESLA")).toBe("TESLA");
  });

  it("tries Kraken's xStock-style names without the trailing X", () => {
    expect(baseSymbolCandidates("AAPLX")).toEqual(["AAPLX", "AAPL"]);
    expect(baseSymbolCandidates("ETH")).toEqual(["ETH"]);
  });
});

describe("assetKeyFor", () => {
  const bySymbol = rwaIdsBySymbol({ apple: "AAPL", tesla: "TSLA", nvidia: "NVDA" });

  it("uses CoinGecko's rwa_id or coin_id when the ticker has one", () => {
    expect(assetKeyFor({ coinId: null, rwaId: "apple", indexId: "AAPL.US" }, bySymbol)).toBe("rwa:apple");
    expect(assetKeyFor({ coinId: "solana", rwaId: null, indexId: "SOL" }, bySymbol)).toBe("coin:solana");
  });

  it("matches a stock perp without an rwa_id on its normalised base symbol", () => {
    expect(assetKeyFor({ coinId: null, rwaId: null, indexId: "AAPL.US" }, bySymbol)).toBe("rwa:apple");
    expect(assetKeyFor({ coinId: null, rwaId: null, indexId: "XYZ:TSLA" }, bySymbol)).toBe("rwa:tesla");
    expect(assetKeyFor({ coinId: null, rwaId: null, indexId: "NVDAX" }, bySymbol)).toBe("rwa:nvidia");
    expect(assetKeyFor({ coinId: null, rwaId: null, indexId: "EURUSD" }, bySymbol)).toBeNull();
  });

  it("refuses a symbol two RWAs claim", () => {
    const clash = rwaIdsBySymbol({ apple: "AAPL", "apple-tokenized": "AAPL", tesla: "TSLA" });
    expect(clash).toEqual({ TSLA: "tesla" });
    expect(assetKeyFor({ coinId: null, rwaId: null, indexId: "AAPL.US" }, clash)).toBeNull();
  });
});
