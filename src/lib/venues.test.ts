import { describe, expect, it } from "vitest";
import { historySymbol, marketUrl } from "./venues";

// CoinGecko ticker symbols as returned for each venue (8 Dec 2026).
describe("venue market symbols", () => {
  it("maps CoinGecko symbols to each venue's own market symbol for funding history", () => {
    expect(historySymbol("phoenix", "JUP")).toBe("JUP");
    expect(historySymbol("pacifica", "JUP-PERP_USDC")).toBe("JUP");
    expect(historySymbol("bulk", "SOL-USD")).toBe("SOL-USD");
  });

  it("has no history symbol for venues without a public history API", () => {
    expect(historySymbol("gmx-perpetuals-v2-solana", "SOL/USD[USDC-USDC]")).toBeNull();
  });

  it("links each venue's market page", () => {
    expect(marketUrl("phoenix", "SOL")).toBe("https://www.phoenix.trade/SOL");
    expect(marketUrl("pacifica", "SOL-PERP_USDC")).toBe("https://app.pacifica.fi/trade/SOL");
    expect(marketUrl("bulk", "SOL-USD")).toBe("https://app.bulk.trade/trade/SOL-USD");
    expect(marketUrl("gmx-perpetuals-v2-solana", "SOL/USD[USDC-USDC]")).toBe("https://gmtrade.xyz/trade/SOL-USD");
  });

  it("escapes symbols in URLs", () => {
    expect(marketUrl("phoenix", "A B")).toBe("https://www.phoenix.trade/A%20B");
  });
});
