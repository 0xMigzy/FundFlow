import { describe, expect, it } from "vitest";

import aster from "./__fixtures__/venues/aster.json";
import backpack from "./__fixtures__/venues/backpack.json";
import binance from "./__fixtures__/venues/binance.json";
import bingx from "./__fixtures__/venues/bingx.json";
import bitget from "./__fixtures__/venues/bitget.json";
import blofin from "./__fixtures__/venues/blofin.json";
import bybit from "./__fixtures__/venues/bybit.json";
import gate from "./__fixtures__/venues/gate.json";
import grvt from "./__fixtures__/venues/grvt.json";
import htx from "./__fixtures__/venues/htx.json";
import kucoin from "./__fixtures__/venues/kucoin.json";
import mexcDetail from "./__fixtures__/venues/mexc-detail.json";
import mexcFunding from "./__fixtures__/venues/mexc-funding.json";
import okx from "./__fixtures__/venues/okx.json";
import orderly from "./__fixtures__/venues/orderly.json";
import phemex from "./__fixtures__/venues/phemex.json";
import phoenix from "./__fixtures__/venues/phoenix.json";
import variational from "./__fixtures__/venues/variational.json";
import whitebit from "./__fixtures__/venues/whitebit.json";
import {
  INTERVAL_FETCHERS,
  parseAster,
  parseBackpack,
  parseBinanceLike,
  parseBingx,
  parseBitget,
  parseBlofin,
  parseBybit,
  parseGate,
  parseGrvt,
  parseHtx,
  parseKucoin,
  parseMexc,
  parseOkx,
  parseOrderly,
  parsePhemex,
  parsePhoenix,
  parseVariational,
  parseWhitebit,
} from "./venue-intervals";
import { VENUES } from "./venues";

const hours = (intervals: Record<string, { hours: number }>) => Object.fromEntries(Object.entries(intervals).map(([s, m]) => [s, m.hours]));

// Each fixture is the venue's own API response, recorded 9 Dec 2026 and trimmed
// to a few markets: BTC (or the first), markets on another interval, one more.
describe("per-market funding intervals, keyed by CoinGecko symbol", () => {
  it("reads venues that give the interval in hours", () => {
    expect(hours(parseBinanceLike(binance))).toEqual({ BTCUSD1: 8, GTCUSDT: 4, LPTUSDT: 4, TRBUSDT: 4 });
    expect(hours(parseBybit(bybit))).toEqual({ BTCPERP: 8, "0GUSDT": 4, "1000000BABYDOGEUSDT": 4, "1000000MOGUSDT": 4 });
    expect(hours(parseHtx(htx))).toEqual({ "BTC-USDT": 8, "XAU-USDT": 4, "IOST-USDT": 4, "ETH-USDT": 8 });
    expect(hours(parseBingx(bingx))).toEqual({ "BTC-USDT": 8, "XTZ-USDT": 4, "AXS-USDT": 4, "ETH-USDT": 8 });
    expect(hours(parseAster(aster))).toEqual({ BTCUSDT: 8, XAUUSD1: 4, ARGUSUSDT: 1 });
  });

  it("converts seconds, milliseconds and minutes to hours", () => {
    expect(hours(parsePhoenix(phoenix))).toEqual({ MSTR: 1, NET: 1 });
    expect(hours(parseGate(gate))).toEqual({ BTC_USDT: 8, "2Z_USDT": 4, "4_USDT": 4, "0G_USDT": 8 });
    expect(hours(parseKucoin(kucoin))).toEqual({ XBTUSDTM: 8, WIFUSDTM: 4, "0GUSDTM": 4, ETHUSDTM: 8 });
    expect(hours(parseWhitebit(whitebit))).toEqual({ BTC_PERP: 8, "0G_PERP": 4, "2Z_PERP": 4, "1INCH_PERP": 8 });
    expect(hours(parseBlofin(blofin))).toEqual({ "BTC-USDC": 8, "ZBT-USDT": 4, "SUPER-USDT": 4, "OPG-USDT": 4 });
  });

  it("works out OKX's interval from its two funding times, swaps only", () => {
    expect(hours(parseOkx(okx))).toEqual({ "BTC-USD-SWAP": 8, "CHIP-USDT-SWAP": 4, "OPG-USDT-SWAP": 4, "LLY-USDT-SWAP": 8 });
  });

  it("maps venue symbols that CoinGecko writes differently", () => {
    // Bitget BTCUSDT is CoinGecko BTCUSDT_UMCBL; Phemex BTCUSDT is BTC-PERPUSDT; Orderly PERP_BTC_USDC is BTC-PERP.
    expect(hours(parseBitget(bitget))).toEqual({ BTCUSDT_UMCBL: 8, XTZUSDT_UMCBL: 4, AXSUSDT_UMCBL: 4, ETHUSDT_UMCBL: 8 });
    expect(hours(parsePhemex(phemex))).toEqual({ "BTC-PERPUSDT": 8, "PAXG-PERPUSDT": 4 });
    expect(hours(parseOrderly(orderly))).toEqual({ "BTC-PERP": 8, "1000BONK-PERP": 4, "1000PEPE-PERP": 8 });
  });

  it("leaves out spot markets, delisted or USDC-settled products, swaps and odd symbols", () => {
    // Backpack's spot BTC_USDC and SOL_USDC; Phemex's delisted HOOKUSDT and USDC BTCUSDC;
    // Variational's daily USFNG-SWAP; Orderly's builder market PERP_ADA_USDC_mythos.
    expect(hours(parseBackpack(backpack))).toEqual({ SOL_USDC_PERP: 1, BTC_USDC_PERP: 1 });
    expect(hours(parseVariational(variational))).toEqual({ "BTC-PERP": 8, "EUL-PERP": 1 });
    expect(hours(parseGrvt(grvt))).toEqual({ BTC_USDT_Perp: 8, ASTER_USDT_Perp: 4 });
  });

  it("keeps the taker fee where a venue sets it per market", () => {
    expect(parseMexc(mexcFunding, mexcDetail)).toEqual({
      BTC_USDT: { hours: 8, takerFeeBps: 1 },
      XAU_USDT: { hours: 4, takerFeeBps: 2 },
      EDEN_USDT: { hours: 4, takerFeeBps: 2 },
      ETH_USDT: { hours: 8, takerFeeBps: 2 },
    });
    expect(parsePhoenix(phoenix).MSTR.takerFeeBps).toBeCloseTo(3.5, 10);
  });

  it("drops a MEXC market it can't find a fee for", () => {
    expect(Object.keys(parseMexc(mexcFunding, { data: [] }))).toEqual([]);
  });

  it("rejects a response that isn't the expected list", () => {
    expect(() => parseGate({ error: "nope" })).toThrow();
    expect(() => parseOkx([])).toThrow();
  });

  it("has a reader for every venue that sets intervals per market, and none for the rest", () => {
    const perMarket = VENUES.filter((v) => v.interval.kind === "perMarket").map((v) => v.id).sort();
    expect(Object.keys(INTERVAL_FETCHERS).sort()).toEqual(perMarket);
  });
});
