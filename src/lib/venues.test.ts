import { describe, expect, it } from "vitest";
import { BENCHMARK_VENUES, phoenixMarketUrl, phoenixSymbol, SPOT_PERP_VENUE_ID, VENUES, venueById } from "./venues";

describe("venues", () => {
  it("has 34 venues, frozen: 4 Solana, 15 CEX, 15 perp DEX, and no GMX listing", () => {
    expect(VENUES).toHaveLength(34);
    expect(new Set(VENUES.map((v) => v.id)).size).toBe(34);
    const count = (type: string) => VENUES.filter((v) => v.type === type).length;
    expect([count("solana"), count("cex"), count("dex")]).toEqual([4, 15, 15]);
    expect(VENUES.some((v) => /gmx/i.test(v.id))).toBe(false);
    expect(venueById("robinhood-chain-lighter-futures")?.name).toBe("Lighter (Robinhood Chain)");
  });

  it("takes the market median across every venue but Phoenix", () => {
    expect(BENCHMARK_VENUES).toHaveLength(33);
    expect(BENCHMARK_VENUES.some((v) => v.id === SPOT_PERP_VENUE_ID)).toBe(false);
  });

  it("cites a primary source for every interval", () => {
    for (const v of VENUES) expect(v.intervalSource, v.id).toMatch(/^https:\/\//);
  });

  it("keeps each venue's checked funding interval", () => {
    const fixed = Object.fromEntries(VENUES.flatMap((v) => (v.interval.kind === "fixed" ? [[v.id, v.interval.hours]] : [])));
    expect(fixed).toEqual({
      pacifica: 1,
      bulk: 1,
      kraken_futures: 1,
      crypto_com_futures: 1,
      bitfinex_futures: 8,
      hyperliquid: 1,
      lighter: 1,
      "robinhood-chain-lighter-futures": 1,
      edgex: 4,
      extended: 1,
      dydx_chain: 1,
      "ondo-perps": 1,
      qfex: 1,
      "sodex-futures": 1,
      "arcus-futures": 1,
      risex: 1,
    });
    // Binance lists only markets off its 8h default.
    expect(venueById("binance_futures")?.interval).toMatchObject({ kind: "perMarket", defaultHours: 8 });
  });

  it("shorts spot + perp hedges on Phoenix", () => {
    expect(SPOT_PERP_VENUE_ID).toBe("phoenix");
  });
});

// CoinGecko ticker symbols as returned for Phoenix (8 Dec 2026).
describe("Phoenix market symbols", () => {
  it("maps CoinGecko's upper-cased kilo tokens back to Phoenix's own symbol", () => {
    expect(phoenixSymbol("JUP")).toBe("JUP");
    expect(phoenixSymbol("KBONK")).toBe("kBONK");
  });

  it("links Phoenix's market page, escaping the symbol", () => {
    expect(phoenixMarketUrl("SOL")).toBe("https://www.phoenix.trade/SOL");
    expect(phoenixMarketUrl("KBONK")).toBe("https://www.phoenix.trade/kBONK");
    expect(phoenixMarketUrl("A B")).toBe("https://www.phoenix.trade/A%20B");
  });
});
