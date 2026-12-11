import { describe, expect, it } from "vitest";
import { MAX_HEDGE_LEVERAGE } from "./math";
import { DEFAULT_LEVERAGE, historySymbol, isSolanaVenue, LEVERAGE_OPTIONS, marketUrl, SOLANA_VENUE_IDS, SOLANA_VENUES, SPOT_PERP_VENUE_ID, VENUES, venueById } from "./venues";

describe("venues", () => {
  it("has four Solana venues", () => {
    expect(SOLANA_VENUES.map((v) => v.name)).toEqual(["Phoenix", "Pacifica", "BULK", "Backpack"]);
    expect(SOLANA_VENUE_IDS).toEqual(["phoenix", "pacifica", "bulk", "backpack-futures"]);
    expect(isSolanaVenue("backpack-futures")).toBe(true);
    expect(isSolanaVenue("binance_futures")).toBe(false);
  });

  it("scans 34 venues, frozen: 4 Solana, 15 CEX, 15 perp DEX, and no GMX listing", () => {
    expect(VENUES).toHaveLength(34);
    expect(new Set(VENUES.map((v) => v.id)).size).toBe(34);
    const count = (type: string) => VENUES.filter((v) => v.type === type).length;
    expect([count("solana"), count("cex"), count("dex")]).toEqual([4, 15, 15]);
    expect(VENUES.some((v) => /gmx/i.test(v.id))).toBe(false);
    expect(venueById("robinhood-chain-lighter-futures")?.name).toBe("Lighter (Robinhood Chain)");
  });

  it("cites a primary source for every interval and fee", () => {
    for (const v of VENUES) {
      expect(v.intervalSource, v.id).toMatch(/^https:\/\//);
      expect(v.takerFeeSource, v.id).toMatch(/^https:\/\//);
      expect(v.takerFeeBps, v.id).toBeGreaterThanOrEqual(0);
    }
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

// CoinGecko ticker symbols as returned for each venue (8 Dec 2026).
describe("venue market symbols", () => {
  it("maps CoinGecko symbols to each venue's own market symbol for funding history", () => {
    expect(historySymbol("phoenix", "JUP")).toBe("JUP");
    expect(historySymbol("bulk", "SOL-USD")).toBe("SOL-USD");
    // CoinGecko upper-cases kilo tokens; the venues' APIs don't.
    expect(historySymbol("backpack-futures", "KBONK_USDC_PERP")).toBe("kBONK_USDC_PERP");
    expect(historySymbol("pacifica", "JUP-PERP_USDC")).toBe("JUP");
    expect(historySymbol("pacifica", "KBONK-PERP_USDC")).toBe("kBONK");
  });

  it("links each venue's market page", () => {
    expect(marketUrl("phoenix", "SOL")).toBe("https://www.phoenix.trade/SOL");
    expect(marketUrl("bulk", "SOL-USD")).toBe("https://app.bulk.trade/trade/SOL-USD");
  });

  // Each checked 11 Dec 2026 against the venue's market list API (SOL, BTC and a kilo market).
  it("links the Solana venues' exact perp pages, kilo markets included", () => {
    expect(marketUrl("phoenix", "KBONK")).toBe("https://www.phoenix.trade/kBONK");
    expect(marketUrl("pacifica", "SOL-PERP_USDC")).toBe("https://app.pacifica.fi/trade/SOL");
    expect(marketUrl("pacifica", "BTC-PERP_USDC")).toBe("https://app.pacifica.fi/trade/BTC");
    expect(marketUrl("pacifica", "KBONK-PERP_USDC")).toBe("https://app.pacifica.fi/trade/kBONK");
    expect(marketUrl("pacifica", "KAITO-PERP_USDC")).toBe("https://app.pacifica.fi/trade/KAITO");
    // Backpack 308-redirects its API symbol (…_USDC_PERP) to the page …_USD_PERP.
    expect(marketUrl("backpack-futures", "SOL_USDC_PERP")).toBe("https://backpack.exchange/trade/SOL_USD_PERP");
    expect(marketUrl("backpack-futures", "KBONK_USDC_PERP")).toBe("https://backpack.exchange/trade/kBONK_USD_PERP");
  });

  it("links each new venue's market page from CoinGecko's symbol", () => {

    expect(marketUrl("bitget_futures", "BTCUSDT_UMCBL")).toBe("https://www.bitget.com/futures/usdt/BTCUSDT");
    expect(marketUrl("okex_swap", "BTC-USDT-SWAP")).toBe("https://www.okx.com/trade-swap/btc-usdt-swap");
    expect(marketUrl("kraken_futures", "PF_XBTUSD")).toBe("https://pro.kraken.com/app/trade/futures-btc-usd-perp");
    expect(marketUrl("phemex_futures", "BTC-PERPUSDT")).toBe("https://phemex.com/futures/BTC-USDT");
    expect(marketUrl("whitebit_futures", "BTC_PERP")).toBe("https://whitebit.com/trade/BTC-PERP?type=futures");
    expect(marketUrl("hyperliquid", "KPEPE-USD")).toBe("https://app.hyperliquid.xyz/trade/kPEPE");
    expect(marketUrl("hyperliquid", "XYZ:NVDA-USD")).toBe("https://app.hyperliquid.xyz/trade/xyz%3ANVDA");
    expect(marketUrl("aster", "BTC-USDT")).toBe("https://www.asterdex.com/en/trade/pro/futures/BTCUSDT");
    expect(marketUrl("lighter", "BTC_USDC")).toBe("https://app.lighter.xyz/trade/BTC");
    expect(marketUrl("robinhood-chain-lighter-futures", "SPY_USDG")).toBe("https://robinhoodchain.lighter.xyz/trade/SPY");
    expect(marketUrl("grvt_futures", "BTC_USDT_PERP")).toBe("https://grvt.io/exchange/perpetual/BTC-USDT");
    expect(marketUrl("risex", "BTC/USDC")).toBe("https://www.rise.trade/trade/BTC-USDC");
    expect(marketUrl("variational-omni", "BTC-PERP")).toBe("https://omni.variational.io/perpetual/BTC");
  });

  it("escapes symbols in URLs", () => {
    expect(marketUrl("phoenix", "A B")).toBe("https://www.phoenix.trade/A%20B");
  });
});

describe("leverage options", () => {
  it("offers 1×, 2× and 3×, defaulting to 1×, up to FundFlow's ceiling", () => {
    expect(LEVERAGE_OPTIONS).toEqual([1, 2, 3]);
    expect(DEFAULT_LEVERAGE).toBe(1);
    expect(Math.max(...LEVERAGE_OPTIONS)).toBe(MAX_HEDGE_LEVERAGE);
  });
});
