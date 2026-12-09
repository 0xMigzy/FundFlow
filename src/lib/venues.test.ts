import { describe, expect, it } from "vitest";
import { historySymbol, marketUrl, SOLANA_VENUE_IDS, SOLANA_VENUES, SPOT_PERP_VENUE_ID } from "./venues";

describe("venues", () => {
  it("scans exactly Phoenix, Pacifica and BULK", () => {
    expect(SOLANA_VENUES.map((v) => v.name)).toEqual(["Phoenix", "Pacifica", "BULK"]);
    expect(SOLANA_VENUE_IDS).toEqual(["phoenix", "pacifica", "bulk"]);
  });

  it("shorts spot + perp hedges on Phoenix", () => {
    expect(SPOT_PERP_VENUE_ID).toBe("phoenix");
  });
});

// CoinGecko ticker symbols as returned for each venue (8 Dec 2026).
describe("venue market symbols", () => {
  it("maps CoinGecko symbols to each venue's own market symbol for funding history", () => {
    expect(historySymbol("phoenix", "JUP")).toBe("JUP");
    expect(historySymbol("pacifica", "JUP-PERP_USDC")).toBe("JUP");
    expect(historySymbol("bulk", "SOL-USD")).toBe("SOL-USD");
  });

  it("links each venue's market page", () => {
    expect(marketUrl("phoenix", "SOL")).toBe("https://www.phoenix.trade/SOL");
    expect(marketUrl("pacifica", "SOL-PERP_USDC")).toBe("https://app.pacifica.fi/trade/SOL");
    expect(marketUrl("bulk", "SOL-USD")).toBe("https://app.bulk.trade/trade/SOL-USD");
  });

  it("escapes symbols in URLs", () => {
    expect(marketUrl("phoenix", "A B")).toBe("https://www.phoenix.trade/A%20B");
  });
});
