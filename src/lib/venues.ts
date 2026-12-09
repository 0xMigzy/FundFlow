// Phoenix, where FundFlow's hedges short, and the 33 other perp venues whose
// CoinGecko funding rates make up the market median shown next to Phoenix's
// rate. Frozen here with the venue facts CoinGecko does not report: each
// venue's funding interval and its source. Every fact was checked on 9 Dec 2026
// against the cited primary source (the venue's docs or its own public API).
//
// Funding unit: CoinGecko's `funding_rate` is a percentage per the market's own
// funding interval (checked against each venue's API), so every rate is turned
// into an hourly rate with the market's interval before any comparison.
//
// Phoenix's current rate comes from its own API (src/lib/phoenix-funding.ts)
// and its 7-day history from GET https://perp-api.phoenix.trade/v1/funding/{symbol}/rates
// (fundingRatePercentage, percent per settlement).
// https://docs.phoenix.trade/api/exchange/get-funding-rate-history.md

export type VenueType = "solana" | "cex" | "dex";

/** The badge next to a venue's name. */
export const VENUE_TYPE_LABEL: Record<VenueType, string> = { solana: "Solana", cex: "CEX", dex: "DEX" };

export type VenueId =
  | "phoenix"
  | "pacifica"
  | "bulk"
  | "backpack-futures"
  | "binance_futures"
  | "okex_swap"
  | "bybit"
  | "bitget_futures"
  | "gate_futures"
  | "mxc_futures"
  | "kumex"
  | "huobi_dm"
  | "kraken_futures"
  | "crypto_com_futures"
  | "bingx_futures"
  | "bitfinex_futures"
  | "phemex_futures"
  | "whitebit_futures"
  | "blofin"
  | "hyperliquid"
  | "aster"
  | "lighter"
  | "robinhood-chain-lighter-futures"
  | "variational-omni"
  | "grvt_futures"
  | "edgex"
  | "extended"
  | "dydx_chain"
  | "orderly_network_derivatives_evm"
  | "ondo-perps"
  | "qfex"
  | "sodex-futures"
  | "arcus-futures"
  | "risex";

/** How long one funding rate covers: one interval for the venue, read per market by the cron, or not verified. */
export type IntervalSpec =
  | { kind: "fixed"; hours: number }
  | { kind: "perMarket"; api: string; defaultHours?: number }
  | { kind: "unverified"; reason: string };

export type Venue = {
  /** CoinGecko derivatives exchange id. */
  id: VenueId;
  /** Brand name shown in the app. */
  name: string;
  type: VenueType;
  interval: IntervalSpec;
  /** Primary source for the interval. */
  intervalSource: string;
  /** Stored interval key for a CoinGecko symbol where the venue's API names the market differently. */
  intervalSymbol?: (symbol: string) => string;
};

// Kilo tokens: CoinGecko upper-cases kBONK as KBONK; venues' pages and APIs use the lower-case k.
const KILO = /^K(BONK|PEPE|SHIB|FLOKI|LUNC|NEIRO|DOGS|SATS|CAT|MOG|X)(?=$|[-_/])/;
const kilo = (symbol: string) => symbol.replace(KILO, "k$1");

/** Phoenix's base taker fee in bps, for markets its market list doesn't price (it reads each market's fee hourly). */
export const PHOENIX_TAKER_FEE_BPS = 3.5;
export const PHOENIX_TAKER_FEE_SOURCE = "https://docs.phoenix.trade/phoenix/matching-engine/fees.md";

export const VENUES: readonly Venue[] = [
  // ---------------------------------------------------------------- Solana
  {
    id: "phoenix",
    name: "Phoenix",
    type: "solana",
    interval: { kind: "perMarket", api: "https://perp-api.phoenix.trade/exchange/markets" },
    intervalSource: "https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate.md",
  },
  {
    id: "pacifica",
    name: "Pacifica",
    type: "solana",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.pacifica.fi/trading-on-pacifica/funding-rates.md",
  },
  {
    id: "bulk",
    name: "BULK",
    type: "solana",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.bulk.trade/bulk-exchange/funding.md",
  },
  {
    id: "backpack-futures",
    name: "Backpack",
    type: "solana",
    interval: { kind: "perMarket", api: "https://api.backpack.exchange/api/v1/markets" },
    intervalSource: "https://support.backpack.exchange/exchange/trading/futures/fees.md",
  },
  // ---------------------------------------------------------------- CEX
  {
    id: "binance_futures",
    name: "Binance",
    type: "cex",
    interval: { kind: "perMarket", api: "https://fapi.binance.com/fapi/v1/fundingInfo", defaultHours: 8 },
    intervalSource: "https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-Info",
  },
  {
    id: "okex_swap",
    name: "OKX",
    type: "cex",
    interval: { kind: "perMarket", api: "https://www.okx.com/api/v5/public/funding-rate?instId=ANY" },
    intervalSource: "https://www.okx.com/docs-v5/en/#public-data-rest-api-get-funding-rate",
  },
  {
    id: "bybit",
    name: "Bybit",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.bybit.com/v5/market/tickers?category=linear" },
    intervalSource: "https://bybit-exchange.github.io/docs/v5/market/tickers",
  },
  {
    id: "bitget_futures",
    name: "Bitget",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.bitget.com/api/v2/mix/market/current-fund-rate?productType=usdt-futures" },
    intervalSource: "https://www.bitget.com/api-doc/contract/market/Get-Current-Funding-Rate",
  },
  {
    id: "gate_futures",
    name: "Gate",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.gateio.ws/api/v4/futures/usdt/contracts" },
    intervalSource: "https://www.gate.com/docs/developers/apiv4/en/#list-all-futures-contracts",
  },
  {
    id: "mxc_futures",
    name: "MEXC",
    type: "cex",
    interval: { kind: "perMarket", api: "https://contract.mexc.com/api/v1/contract/funding_rate" },
    intervalSource: "https://mexcdevelop.github.io/apidocs/contract_v1_en/#get-contract-funding-rate",
  },
  {
    id: "kumex",
    name: "KuCoin",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api-futures.kucoin.com/api/v1/contracts/active" },
    intervalSource: "https://www.kucoin.com/docs-new/rest/futures-trading/market-data/get-all-symbols",
  },
  {
    id: "huobi_dm",
    name: "HTX",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.hbdm.com/linear-swap-api/v1/swap_contract_info" },
    intervalSource: "https://www.htx.com/en-us/opend/newApiPages/?id=8cb85e75-77b5-11ed-9966-0242ac110003",
  },
  {
    id: "kraken_futures",
    name: "Kraken",
    type: "cex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://www.kraken.com/learn/trading/perpetual-futures-contracts",
  },
  {
    id: "crypto_com_futures",
    name: "Crypto.com",
    type: "cex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://help.crypto.com/en/articles/4894449-funding-and-session-settlement",
  },
  {
    id: "bingx_futures",
    name: "BingX",
    type: "cex",
    interval: { kind: "perMarket", api: "https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex" },
    intervalSource: "https://bingx-api.github.io/docs/#/en-us/swapV2/market-api.html",
  },
  {
    id: "bitfinex_futures",
    name: "Bitfinex",
    type: "cex",
    interval: { kind: "fixed", hours: 8 },
    intervalSource: "https://docs.bitfinex.com/reference/rest-public-derivatives-status",
  },
  {
    id: "phemex_futures",
    name: "Phemex",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.phemex.com/public/products" },
    intervalSource: "https://api.phemex.com/public/products",
  },
  {
    id: "whitebit_futures",
    name: "WhiteBIT",
    type: "cex",
    interval: { kind: "perMarket", api: "https://whitebit.com/api/v4/public/futures" },
    intervalSource: "https://docs.whitebit.com/products/futures/overview.md",
  },
  {
    id: "blofin",
    name: "BloFin",
    type: "cex",
    interval: { kind: "perMarket", api: "https://openapi.blofin.com/api/v1/market/funding-rate" },
    intervalSource: "https://docs.blofin.com/index.html#get-funding-rate",
  },
  // ---------------------------------------------------------------- Perp DEX
  {
    id: "hyperliquid",
    name: "Hyperliquid",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding",
  },
  {
    id: "aster",
    name: "Aster",
    type: "dex",
    interval: { kind: "perMarket", api: "https://fapi.asterdex.com/fapi/v3/fundingInfo" },
    intervalSource: "https://github.com/asterdex/api-docs/blob/master/V3%28Recommended%29/EN/aster-finance-futures-api-v3.md#get-funding-rate-config",
    intervalSymbol: (s) => s.replace(/-/g, ""),
  },
  {
    id: "lighter",
    name: "Lighter",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.lighter.xyz/trading/funding",
  },
  {
    id: "robinhood-chain-lighter-futures",
    name: "Lighter (Robinhood Chain)",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.lighter.xyz/developers/robinhood-chain/overview",
  },
  {
    id: "variational-omni",
    name: "Variational",
    type: "dex",
    interval: { kind: "perMarket", api: "https://omni-client-api.prod.ap-northeast-1.variational.io/metadata/v2/stats" },
    intervalSource: "https://docs.variational.io/omni/trading/funding-rates",
  },
  {
    id: "grvt_futures",
    name: "GRVT",
    type: "dex",
    interval: { kind: "perMarket", api: "https://market-data.grvt.io/full/v1/all_instruments" },
    intervalSource: "https://help.grvt.io/en/articles/12555039-funding-rate-mechanism",
  },
  {
    id: "edgex",
    name: "edgeX",
    type: "dex",
    interval: { kind: "fixed", hours: 4 },
    intervalSource: "https://edgex-prod-v2.edgex.exchange/api/v2/public/meta/getMetaData",
  },
  {
    id: "extended",
    name: "Extended",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.extended.exchange/trading/funding-payments",
  },
  {
    id: "dydx_chain",
    name: "dYdX",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.dydx.xyz/concepts/trading/funding",
  },
  {
    id: "orderly_network_derivatives_evm",
    name: "Orderly",
    type: "dex",
    interval: { kind: "perMarket", api: "https://api.orderly.org/v1/public/info" },
    intervalSource: "https://orderly.network/docs/introduction/trade-on-orderly/perpetual-futures/funding-rate",
    // Orderly has no trading page of its own; this is its market dashboard.
  },
  {
    id: "ondo-perps",
    name: "Ondo Perps",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.ondoperps.xyz/funding-rates",
  },
  {
    id: "qfex",
    name: "QFEX",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.qfex.com/qfex/funding",
  },
  {
    id: "sodex-futures",
    name: "SoDEX",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.sodex.com/trading-mechanics/funding",
  },
  {
    id: "arcus-futures",
    name: "Arcus",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.arcus.xyz/concepts/perpetuals/funding",
  },
  {
    id: "risex",
    name: "RISEx",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.risechain.com/docs/risex/trading/funding",
  },
];

export const VENUE_IDS = VENUES.map((v) => v.id);

/** Spot + perp hedges short on Phoenix and buy the spot leg on Jupiter. */
export const SPOT_PERP_VENUE_ID: VenueId = "phoenix";

/** The venues in the market median: every venue but Phoenix. */
export const BENCHMARK_VENUES = VENUES.filter((v) => v.id !== SPOT_PERP_VENUE_ID);

/** Identifies one venue market in stored history, snapshots and spot rows. */
export const historyKey = (venueId: string, symbol: string) => `${venueId}|${symbol}`;

export function venueById(id: string): Venue | undefined {
  return VENUES.find((v) => v.id === id);
}

/** Phoenix's own symbol for a CoinGecko symbol (its history API and trade page). */
export const phoenixSymbol = (coingeckoSymbol: string) => kilo(coingeckoSymbol);

/** The market's trade page on Phoenix. */
export function phoenixMarketUrl(coingeckoSymbol: string): string {
  return `https://www.phoenix.trade/${encodeURIComponent(phoenixSymbol(coingeckoSymbol))}`;
}

// Hedge size and hold used for the estimates (design methodology).
export const SPOT_PERP_SIZE_USD = 1_000;
export const HOLD_DAYS = 7;
