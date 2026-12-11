// The 34 perp venues FundFlow scans, frozen here with the venue facts
// CoinGecko does not report: funding interval, base taker fee, trade page.
// Every fact was checked on 9 Dec 2026 against the cited primary source (the
// venue's docs or its own public API); the full notes, live checks and per-market
// interval counts are in docs/research/coingecko-venues.md.
//
// Funding unit: CoinGecko's `funding_rate` is a percentage per the market's own
// funding interval (checked against each venue's API), so every rate is turned
// into an hourly rate with the market's interval before any comparison.
//
// Solana venues: the current rate comes from each venue's own API
// (src/lib/solana-funding.ts) and 7-day history from their history APIs:
// - Phoenix: GET https://perp-api.phoenix.trade/v1/funding/{symbol}/rates
//   (fundingRatePercentage, percent per settlement). https://docs.phoenix.trade/api/exchange/get-funding-rate-history.md
// - Pacifica: GET https://api.pacifica.fi/api/v1/funding_rate/history?symbol=…
//   (funding_rate, fraction per hour, settled hourly; limit up to 4000, cursor paging).
//   https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-historical-funding.md
// - BULK: GET https://portfolio-api.bulk.trade/v1/markets/{symbol}/funding-rates
//   (fundingRate, fraction per hour). https://docs.bulk.trade/api-reference/getHistoricalFundingRates.md
// - Backpack: GET https://api.backpack.exchange/api/v1/fundingRates?symbol=…
//   (fundingRate, fraction per hour; newest first). https://docs.backpack.exchange/#tag/Markets/operation/get_funding_interval_rates
//
// Taker fees are each venue's base tier (no volume, token or VIP discount).
// Where a venue charges some markets differently, `feeNote` says which figure
// FundFlow uses; MEXC and Phoenix fees are read per market.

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
  /** Base-tier taker fee per trade, in basis points. */
  takerFeeBps: number;
  takerFeeSource: string;
  /** Where some markets pay a different fee, what FundFlow does about it. */
  feeNote?: string;
  /** The market's trade page on the venue, from CoinGecko's symbol. */
  tradeUrl: (symbol: string) => string;
  /** Stored interval key for a CoinGecko symbol where the venue's API names the market differently. */
  intervalSymbol?: (symbol: string) => string;
  /** Markets whose taker fee FundFlow can't verify; they are shown but not ranked. */
  feeUnverified?: (symbol: string) => boolean;
  /** Solana venues: the venue's funding history API (see above). */
  history?: { endpoint: string; docs: string };
};

// Kilo tokens: CoinGecko upper-cases kBONK as KBONK; venues' pages and APIs use the lower-case k.
export const KILO = /^K(BONK|PEPE|SHIB|FLOKI|LUNC|NEIRO|DOGS|SATS|CAT|MOG|X)(?=$|[-_/])/;
const kilo = (symbol: string) => symbol.replace(KILO, "k$1");
const enc = encodeURIComponent;
/** Pacifica's own market symbol from CoinGecko's: "KBONK-PERP_USDC" → "kBONK". */
export const pacificaSymbol = (coingeckoSymbol: string) => kilo(coingeckoSymbol.replace(/-PERP_USDC$/, ""));

export const VENUES: readonly Venue[] = [
  // ---------------------------------------------------------------- Solana
  {
    id: "phoenix",
    name: "Phoenix",
    type: "solana",
    interval: { kind: "perMarket", api: "https://perp-api.phoenix.trade/exchange/markets" },
    intervalSource: "https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate.md",
    takerFeeBps: 3.5,
    takerFeeSource: "https://docs.phoenix.trade/phoenix/matching-engine/fees.md",
    feeNote: "Read per market from Phoenix's market list (its FX markets charge 0.35 bps).",
    tradeUrl: (s) => `https://www.phoenix.trade/${enc(kilo(s))}`,
    history: {
      endpoint: "https://perp-api.phoenix.trade/v1/funding/{symbol}/rates",
      docs: "https://docs.phoenix.trade/api/exchange/get-funding-rate-history.md",
    },
  },
  {
    // Checked 11 Dec 2026: funding settles every hour, positive = longs pay shorts
    // (docs below); base taker 0.040% (tier 1). CoinGecko symbol "BTC-PERP_USDC",
    // Pacifica's own symbol "BTC" (kilo tokens "kBONK"); the app route is
    // /trade/[[...symbol]] with Pacifica's symbol.
    id: "pacifica",
    name: "Pacifica",
    type: "solana",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.pacifica.fi/trading-on-pacifica/funding-rates.md",
    takerFeeBps: 4,
    takerFeeSource: "https://docs.pacifica.fi/trading-on-pacifica/trading-fees.md",
    tradeUrl: (s) => `https://app.pacifica.fi/trade/${enc(pacificaSymbol(s))}`,
    history: {
      endpoint: "https://api.pacifica.fi/api/v1/funding_rate/history",
      docs: "https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-historical-funding.md",
    },
  },
  {
    id: "bulk",
    name: "BULK",
    type: "solana",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.bulk.trade/bulk-exchange/funding.md",
    takerFeeBps: 3.5,
    takerFeeSource: "https://docs.bulk.trade/bulk-exchange/fees.md",
    feeNote: "3.5 bps on crypto; TradFi markets charge 1.5 bps, so FundFlow's cost for them is on the high side.",
    tradeUrl: (s) => `https://app.bulk.trade/trade/${enc(s)}`,
    history: {
      endpoint: "https://portfolio-api.bulk.trade/v1/markets/{symbol}/funding-rates",
      docs: "https://docs.bulk.trade/api-reference/getHistoricalFundingRates.md",
    },
  },
  {
    id: "backpack-futures",
    name: "Backpack",
    type: "solana",
    interval: { kind: "perMarket", api: "https://api.backpack.exchange/api/v1/markets" },
    intervalSource: "https://support.backpack.exchange/exchange/trading/futures/fees.md",
    takerFeeBps: 5,
    takerFeeSource: "https://support.backpack.exchange/exchange/trading-fees.md",
    // Backpack 308-redirects /trade/SOL_USDC_PERP to /trade/SOL_USD_PERP (checked 11 Dec 2026), so link the final page.
    tradeUrl: (s) => `https://backpack.exchange/trade/${enc(kilo(s).replace(/_USDC_PERP$/, "_USD_PERP"))}`,
    history: {
      endpoint: "https://api.backpack.exchange/api/v1/fundingRates",
      docs: "https://docs.backpack.exchange/#tag/Markets/operation/get_funding_interval_rates",
    },
  },
  // ---------------------------------------------------------------- CEX
  {
    id: "binance_futures",
    name: "Binance",
    type: "cex",
    interval: { kind: "perMarket", api: "https://fapi.binance.com/fapi/v1/fundingInfo", defaultHours: 8 },
    intervalSource: "https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-Info",
    takerFeeBps: 5,
    takerFeeSource: "https://www.binance.com/en/fee/futureFee",
    tradeUrl: (s) => `https://www.binance.com/en/futures/${enc(s)}`,
  },
  {
    id: "okex_swap",
    name: "OKX",
    type: "cex",
    interval: { kind: "perMarket", api: "https://www.okx.com/api/v5/public/funding-rate?instId=ANY" },
    intervalSource: "https://www.okx.com/docs-v5/en/#public-data-rest-api-get-funding-rate",
    takerFeeBps: 5,
    takerFeeSource: "https://www.okx.com/help/how-to-calculate-the-contract-transaction-fee",
    tradeUrl: (s) => `https://www.okx.com/trade-swap/${enc(s.toLowerCase())}`,
  },
  {
    id: "bybit",
    name: "Bybit",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.bybit.com/v5/market/tickers?category=linear" },
    intervalSource: "https://bybit-exchange.github.io/docs/v5/market/tickers",
    takerFeeBps: 5.5,
    takerFeeSource: "https://www.bybit.com/en/fee/futures",
    tradeUrl: (s) => `https://www.bybit.com/trade/usdt/${enc(s)}`,
  },
  {
    id: "bitget_futures",
    name: "Bitget",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.bitget.com/api/v2/mix/market/current-fund-rate?productType=usdt-futures" },
    intervalSource: "https://www.bitget.com/api-doc/contract/market/Get-Current-Funding-Rate",
    takerFeeBps: 6,
    takerFeeSource: "https://api.bitget.com/api/v2/mix/market/contracts?productType=usdt-futures",
    tradeUrl: (s) => `https://www.bitget.com/futures/usdt/${enc(s.replace(/_UMCBL$/, ""))}`,
  },
  {
    id: "gate_futures",
    name: "Gate",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.gateio.ws/api/v4/futures/usdt/contracts" },
    intervalSource: "https://www.gate.com/docs/developers/apiv4/en/#list-all-futures-contracts",
    takerFeeBps: 7.5,
    takerFeeSource: "https://api.gateio.ws/api/v4/futures/usdt/contracts",
    feeNote: "Gate's contracts API lists 7.5 bps on every contract while its futures page says 5 bps; FundFlow uses the higher figure.",
    tradeUrl: (s) => `https://www.gate.com/futures/USDT/${enc(s)}`,
  },
  {
    id: "mxc_futures",
    name: "MEXC",
    type: "cex",
    interval: { kind: "perMarket", api: "https://contract.mexc.com/api/v1/contract/funding_rate" },
    intervalSource: "https://mexcdevelop.github.io/apidocs/contract_v1_en/#get-contract-funding-rate",
    takerFeeBps: 2,
    takerFeeSource: "https://contract.mexc.com/api/v1/contract/detail",
    feeNote: "Read per market from MEXC's contract list (0 to 10 bps).",
    tradeUrl: (s) => `https://www.mexc.com/futures/${enc(s)}`,
  },
  {
    id: "kumex",
    name: "KuCoin",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api-futures.kucoin.com/api/v1/contracts/active" },
    intervalSource: "https://www.kucoin.com/docs-new/rest/futures-trading/market-data/get-all-symbols",
    takerFeeBps: 6,
    takerFeeSource: "https://api-futures.kucoin.com/api/v1/contracts/active",
    tradeUrl: (s) => `https://www.kucoin.com/trade/futures/${enc(s)}`,
  },
  {
    id: "huobi_dm",
    name: "HTX",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.hbdm.com/linear-swap-api/v1/swap_contract_info" },
    intervalSource: "https://www.htx.com/en-us/opend/newApiPages/?id=8cb85e75-77b5-11ed-9966-0242ac110003",
    takerFeeBps: 6,
    takerFeeSource: "https://www.htx.com/en-in/support/900000089923/",
    tradeUrl: (s) => `https://www.htx.com/futures/exchange/${enc(s.toLowerCase().replace("-", "_"))}`,
  },
  {
    id: "kraken_futures",
    name: "Kraken",
    type: "cex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://www.kraken.com/learn/trading/perpetual-futures-contracts",
    takerFeeBps: 5,
    takerFeeSource: "https://futures.kraken.com/derivatives/api/v3/feeschedules",
    tradeUrl: (s) => {
      const base = s.replace(/^PF_/, "").replace(/USD$/, "").toLowerCase();
      return `https://pro.kraken.com/app/trade/futures-${enc(base === "xbt" ? "btc" : base)}-usd-perp`;
    },
  },
  {
    id: "crypto_com_futures",
    name: "Crypto.com",
    type: "cex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://help.crypto.com/en/articles/4894449-funding-and-session-settlement",
    takerFeeBps: 4,
    takerFeeSource: "https://crypto.com/exchange/document/fees-limits",
    tradeUrl: (s) => `https://crypto.com/exchange/trade/${enc(s)}`,
  },
  {
    id: "bingx_futures",
    name: "BingX",
    type: "cex",
    interval: { kind: "perMarket", api: "https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex" },
    intervalSource: "https://bingx-api.github.io/docs/#/en-us/swapV2/market-api.html",
    takerFeeBps: 5,
    takerFeeSource: "https://bingx.com/en/support/costs/",
    tradeUrl: (s) => `https://bingx.com/en/perpetual/${enc(s)}`,
  },
  {
    id: "bitfinex_futures",
    name: "Bitfinex",
    type: "cex",
    interval: { kind: "fixed", hours: 8 },
    intervalSource: "https://docs.bitfinex.com/reference/rest-public-derivatives-status",
    takerFeeBps: 0,
    takerFeeSource: "https://www.bitfinex.com/fees",
    tradeUrl: (s) => `https://trading.bitfinex.com/t/${enc(s)}`,
  },
  {
    id: "phemex_futures",
    name: "Phemex",
    type: "cex",
    interval: { kind: "perMarket", api: "https://api.phemex.com/public/products" },
    intervalSource: "https://api.phemex.com/public/products",
    takerFeeBps: 6,
    takerFeeSource: "https://phemex.com/fees-conditions",
    tradeUrl: (s) =>
      s.includes("-PERPUSD")
        ? `https://phemex.com/futures/${enc(s.replace("-PERP", "-"))}`
        : `https://phemex.com/futures/inverse/${enc(s.replace(/-PERP$/, "-USD"))}`,
  },
  {
    id: "whitebit_futures",
    name: "WhiteBIT",
    type: "cex",
    interval: { kind: "perMarket", api: "https://whitebit.com/api/v4/public/futures" },
    intervalSource: "https://docs.whitebit.com/products/futures/overview.md",
    takerFeeBps: 5.5,
    takerFeeSource: "https://whitebit.com/api/v4/public/markets",
    tradeUrl: (s) => `https://whitebit.com/trade/${enc(s.replace("_", "-"))}?type=futures`,
  },
  {
    id: "blofin",
    name: "BloFin",
    type: "cex",
    interval: { kind: "perMarket", api: "https://openapi.blofin.com/api/v1/market/funding-rate" },
    intervalSource: "https://docs.blofin.com/index.html#get-funding-rate",
    takerFeeBps: 6,
    takerFeeSource: "https://blofin.com/fees",
    tradeUrl: (s) => `https://blofin.com/futures/${enc(s)}`,
  },
  // ---------------------------------------------------------------- Perp DEX
  {
    id: "hyperliquid",
    name: "Hyperliquid",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding",
    takerFeeBps: 4.5,
    takerFeeSource: "https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees",
    feeNote: "Markets deployed by third parties (XYZ:, PARA:, IO: …) add the deployer's fee share, so they aren't ranked.",
    feeUnverified: (s) => s.includes(":"),
    tradeUrl: (s) => {
      const coin = s.replace(/-USD$/, "");
      const [dex, name] = coin.includes(":") ? coin.split(":") : [null, coin];
      return `https://app.hyperliquid.xyz/trade/${enc(dex ? `${dex.toLowerCase()}:${name}` : kilo(name))}`;
    },
  },
  {
    id: "aster",
    name: "Aster",
    type: "dex",
    interval: { kind: "perMarket", api: "https://fapi.asterdex.com/fapi/v3/fundingInfo" },
    intervalSource: "https://github.com/asterdex/api-docs/blob/master/V3%28Recommended%29/EN/aster-finance-futures-api-v3.md#get-funding-rate-config",
    takerFeeBps: 4,
    takerFeeSource: "https://docs.asterdexcorp.com/trading/perpetuals/fees-and-specs/fees",
    feeNote: "4 bps is Aster's general crypto rate; its listed \"Group B\" pairs charge 10 bps and RWA pairs 1.25 bps.",
    intervalSymbol: (s) => s.replace(/-/g, ""),
    tradeUrl: (s) => `https://www.asterdex.com/en/trade/pro/futures/${enc(s.replace(/-/g, ""))}`,
  },
  {
    id: "lighter",
    name: "Lighter",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.lighter.xyz/trading/funding",
    takerFeeBps: 0,
    takerFeeSource: "https://docs.lighter.xyz/trading/trading-fees",
    feeNote: "Standard accounts trade free with a 300 ms taker delay; Premium accounts pay 2.8 bps.",
    tradeUrl: (s) => `https://app.lighter.xyz/trade/${enc(s.replace(/_USDC$/, ""))}`,
  },
  {
    id: "robinhood-chain-lighter-futures",
    name: "Lighter (Robinhood Chain)",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.lighter.xyz/developers/robinhood-chain/overview",
    takerFeeBps: 0,
    takerFeeSource: "https://docs.lighter.xyz/developers/robinhood-chain/overview",
    feeNote: "Standard accounts trade free; Plus and Premium accounts pay 1.5 and 3.5 bps.",
    tradeUrl: (s) => `https://robinhoodchain.lighter.xyz/trade/${enc(s.replace(/_USDG$/, ""))}`,
  },
  {
    id: "variational-omni",
    name: "Variational",
    type: "dex",
    interval: { kind: "perMarket", api: "https://omni-client-api.prod.ap-northeast-1.variational.io/metadata/v2/stats" },
    intervalSource: "https://docs.variational.io/omni/trading/funding-rates",
    takerFeeBps: 0,
    takerFeeSource: "https://docs.variational.io/omni/trading/fees",
    feeNote: "No trading fee; Variational earns its bid-ask spread instead. Its daily-settled swaps aren't ranked.",
    tradeUrl: (s) =>
      s.endsWith("-SWAP")
        ? `https://omni.variational.io/swap/${enc(s.replace(/-SWAP$/, ""))}`
        : `https://omni.variational.io/perpetual/${enc(s.replace(/-PERP$/, ""))}`,
  },
  {
    id: "grvt_futures",
    name: "GRVT",
    type: "dex",
    interval: { kind: "perMarket", api: "https://market-data.grvt.io/full/v1/all_instruments" },
    intervalSource: "https://help.grvt.io/en/articles/12555039-funding-rate-mechanism",
    takerFeeBps: 4.5,
    takerFeeSource: "https://help.grvt.io/en/articles/9614699-how-does-grvt-s-fee-model-work",
    tradeUrl: (s) => {
      const [base, quote] = s.split("_");
      return `https://grvt.io/exchange/perpetual/${enc(`${base}-${quote}`)}`;
    },
  },
  {
    id: "edgex",
    name: "edgeX",
    type: "dex",
    interval: { kind: "fixed", hours: 4 },
    intervalSource: "https://edgex-prod-v2.edgex.exchange/api/v2/public/meta/getMetaData",
    takerFeeBps: 4.5,
    takerFeeSource: "https://edgex-prod-v2.edgex.exchange/api/v2/public/meta/getMetaData",
    tradeUrl: (s) => `https://pro.edgex.exchange/trade/${enc(s.replace(/-/g, ""))}`,
  },
  {
    id: "extended",
    name: "Extended",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.extended.exchange/trading/funding-payments",
    takerFeeBps: 3.5,
    takerFeeSource: "https://docs.extended.exchange/trading/trading-fees-and-rebates",
    feeNote: "3.5 bps on crypto; RWA markets charge 1.5 bps, so FundFlow's cost for them is on the high side.",
    tradeUrl: (s) => `https://app.extended.exchange/perp/${enc(kilo(s))}`,
  },
  {
    id: "dydx_chain",
    name: "dYdX",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.dydx.xyz/concepts/trading/funding",
    takerFeeBps: 5,
    takerFeeSource: "https://docs.dydx.xyz/concepts/trading/rewards",
    tradeUrl: (s) => `https://dydx.trade/trade/${enc(s)}`,
  },
  {
    id: "orderly_network_derivatives_evm",
    name: "Orderly",
    type: "dex",
    interval: { kind: "perMarket", api: "https://api.orderly.org/v1/public/info" },
    intervalSource: "https://orderly.network/docs/introduction/trade-on-orderly/perpetual-futures/funding-rate",
    takerFeeBps: 3,
    takerFeeSource: "https://orderly.network/docs/introduction/trade-on-orderly/trading-basics/trading-fees",
    feeNote: "3 bps is Orderly's own fee; the app you trade through can add its own.",
    // Orderly has no trading page of its own; this is its market dashboard.
    tradeUrl: (s) => `https://dashboard.orderly.network/markets/${enc(s.replace(/-PERP$/, ""))}`,
  },
  {
    id: "ondo-perps",
    name: "Ondo Perps",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.ondoperps.xyz/funding-rates",
    takerFeeBps: 5,
    takerFeeSource: "https://api.ondoperps.xyz/v1/perps/fee_tiers",
    tradeUrl: (s) => `https://app.ondoperps.xyz/trade/perps/${enc(s)}`,
  },
  {
    id: "qfex",
    name: "QFEX",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.qfex.com/qfex/funding",
    takerFeeBps: 10,
    takerFeeSource: "https://docs.qfex.com/qfex/fees",
    feeNote: "10 bps on single stocks (most of its markets); commodities and indices charge 5 bps.",
    tradeUrl: (s) => `https://www.qfex.com/trade/${enc(s)}`,
  },
  {
    id: "sodex-futures",
    name: "SoDEX",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.sodex.com/trading-mechanics/funding",
    takerFeeBps: 4,
    takerFeeSource: "https://docs.sodex.com/trading-mechanics/trading-fees",
    tradeUrl: (s) => `https://sodex.com/trade/futures/${enc(s)}`,
  },
  {
    id: "arcus-futures",
    name: "Arcus",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.arcus.xyz/concepts/perpetuals/funding",
    takerFeeBps: 4.5,
    takerFeeSource: "https://api.arcus.xyz/v1/markets",
    feeNote: "4.5 bps on crypto; equity, commodity and index markets charge 2.25 bps.",
    tradeUrl: (s) => `https://app.arcus.xyz/trade/perpetuals/${enc(s)}`,
  },
  {
    id: "risex",
    name: "RISEx",
    type: "dex",
    interval: { kind: "fixed", hours: 1 },
    intervalSource: "https://docs.risechain.com/docs/risex/trading/funding",
    takerFeeBps: 3,
    takerFeeSource: "https://docs.risechain.com/docs/risex/trading/fees",
    tradeUrl: (s) => `https://www.rise.trade/trade/${enc(s.replace("/", "-"))}`,
  },
];

export const VENUE_IDS = VENUES.map((v) => v.id);

export const SOLANA_VENUES = VENUES.filter((v) => v.type === "solana");
export const SOLANA_VENUE_IDS = SOLANA_VENUES.map((v) => v.id);

export function isSolanaVenue(id: string): boolean {
  return SOLANA_VENUE_IDS.some((v) => v === id);
}

/** Spot + perp hedges short on Phoenix and buy the spot leg on Jupiter. */
export const SPOT_PERP_VENUE_ID: VenueId = "phoenix";

/** Identifies one venue market in stored history, snapshots and spot rows. */
export const historyKey = (venueId: string, symbol: string) => `${venueId}|${symbol}`;

export function venueById(id: string): Venue | undefined {
  return VENUES.find((v) => v.id === id);
}

/** The venue's own symbol for its funding history API. */
export function historySymbol(venueId: VenueId, coingeckoSymbol: string): string {
  if (venueId === "pacifica") return pacificaSymbol(coingeckoSymbol);
  if (venueId === "backpack-futures" || venueId === "phoenix") return kilo(coingeckoSymbol);
  return coingeckoSymbol;
}

/** The market's trade page on the venue. */
export function marketUrl(venueId: VenueId, coingeckoSymbol: string): string {
  const venue = venueById(venueId);
  if (!venue) throw new Error(`Unknown venue ${venueId}`);
  return venue.tradeUrl(coingeckoSymbol);
}

// Hedge size used for the estimates (design methodology); holds per hedge type live in src/lib/earn-view.ts.
export const SPOT_PERP_SIZE_USD = 1_000;
/** Leverage a hedge's short can use (1×–3×, MAX_HEDGE_LEVERAGE); Earn ranks at DEFAULT_LEVERAGE. */
export const LEVERAGE_OPTIONS = [1, 2, 3] as const;
export const DEFAULT_LEVERAGE = 1;
