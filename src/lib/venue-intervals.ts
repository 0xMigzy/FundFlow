// Per-market funding intervals, read by the hourly cron from each venue's
// public API (one or two calls per venue) and stored in Turso
// (funding_intervals). Every parser maps the venue's symbol to CoinGecko's.
// Sources and checks: src/lib/venues.ts and docs/research/coingecko-venues.md.
import { z } from "zod";

import type { VenueId } from "@/lib/venues";

const HOUR = 3600;

/** A market's funding interval in hours, and its own taker fee where the venue sets fees per market. */
export type MarketInterval = { hours: number; takerFeeBps?: number };
export type MarketIntervals = Record<string, MarketInterval>;

const positive = (hours: number) => Number.isFinite(hours) && hours > 0;

/** Keeps markets with a positive interval, keyed by CoinGecko symbol. */
function collect<T>(rows: readonly T[], read: (row: T) => [symbol: string, hours: number] | null): MarketIntervals {
  const out: MarketIntervals = {};
  for (const row of rows) {
    const entry = read(row);
    if (entry && positive(entry[1])) out[entry[0]] = { hours: entry[1] };
  }
  return out;
}

const num = z.union([z.number(), z.string()]).transform(Number);

// Phoenix: GET https://perp-api.phoenix.trade/exchange/markets, fundingIntervalSeconds
// and takerFee (a fraction; its FX markets charge a tenth of the usual fee).
export function parsePhoenix(json: unknown): MarketIntervals {
  const rows = z.array(z.object({ symbol: z.string(), fundingIntervalSeconds: num, takerFee: num.optional() })).parse(json);
  const out = collect(rows, (r) => [r.symbol, r.fundingIntervalSeconds / HOUR]);
  for (const r of rows) if (out[r.symbol] && r.takerFee !== undefined) out[r.symbol].takerFeeBps = r.takerFee * 10_000;
  return out;
}

// Backpack: GET https://api.backpack.exchange/api/v1/markets, fundingInterval in ms, perps only.
export function parseBackpack(json: unknown): MarketIntervals {
  const rows = z.array(z.object({ symbol: z.string(), marketType: z.string(), fundingInterval: num.nullable().optional() })).parse(json);
  return collect(rows, (r) => (r.marketType === "PERP" && r.fundingInterval ? [r.symbol, r.fundingInterval / (HOUR * 1000)] : null));
}

// Binance USDⓈ-M: GET https://fapi.binance.com/fapi/v1/fundingInfo lists markets
// whose interval isn't the default 8h; the venue's spec supplies that default.
export function parseBinanceLike(json: unknown): MarketIntervals {
  const rows = z.array(z.object({ symbol: z.string(), fundingIntervalHours: num })).parse(json);
  return collect(rows, (r) => [r.symbol, r.fundingIntervalHours]);
}

// OKX: GET https://www.okx.com/api/v5/public/funding-rate?instId=ANY; no interval
// field, so nextFundingTime − fundingTime; swaps only.
export function parseOkx(json: unknown): MarketIntervals {
  const { data } = z
    .object({ data: z.array(z.object({ instId: z.string(), instType: z.string(), fundingTime: num, nextFundingTime: num })) })
    .parse(json);
  return collect(data, (r) => (r.instType === "SWAP" ? [r.instId, (r.nextFundingTime - r.fundingTime) / (HOUR * 1000)] : null));
}

// Bybit: GET https://api.bybit.com/v5/market/tickers?category=linear, fundingIntervalHour.
export function parseBybit(json: unknown): MarketIntervals {
  const { result } = z
    .object({ result: z.object({ list: z.array(z.object({ symbol: z.string(), fundingIntervalHour: num.optional() })) }) })
    .parse(json);
  return collect(result.list, (r) => (r.fundingIntervalHour === undefined ? null : [r.symbol, r.fundingIntervalHour]));
}

// Bitget: GET https://api.bitget.com/api/v2/mix/market/current-fund-rate?productType=usdt-futures,
// fundingRateInterval in hours; CoinGecko adds "_UMCBL" to the symbol.
export function parseBitget(json: unknown): MarketIntervals {
  const { data } = z.object({ data: z.array(z.object({ symbol: z.string(), fundingRateInterval: num })) }).parse(json);
  return collect(data, (r) => [`${r.symbol}_UMCBL`, r.fundingRateInterval]);
}

// Gate: GET https://api.gateio.ws/api/v4/futures/usdt/contracts, funding_interval in seconds.
export function parseGate(json: unknown): MarketIntervals {
  const rows = z.array(z.object({ name: z.string(), funding_interval: num })).parse(json);
  return collect(rows, (r) => [r.name, r.funding_interval / HOUR]);
}

// MEXC: GET https://contract.mexc.com/api/v1/contract/funding_rate (collectCycle, hours)
// and /contract/detail (takerFeeRate, a fraction; MEXC sets fees per market).
export function parseMexc(fundingJson: unknown, detailJson: unknown): MarketIntervals {
  const funding = z.object({ data: z.array(z.object({ symbol: z.string(), collectCycle: num })) }).parse(fundingJson);
  const detail = z.object({ data: z.array(z.object({ symbol: z.string(), takerFeeRate: num })) }).parse(detailJson);
  const fees = new Map(detail.data.map((d) => [d.symbol, d.takerFeeRate * 10_000]));
  const out = collect(funding.data, (r) => [r.symbol, r.collectCycle]);
  for (const [symbol, interval] of Object.entries(out)) {
    const fee = fees.get(symbol);
    // Without its own fee the market can't be costed.
    if (fee === undefined) delete out[symbol];
    else interval.takerFeeBps = fee;
  }
  return out;
}

// KuCoin Futures: GET https://api-futures.kucoin.com/api/v1/contracts/active, fundingRateGranularity in ms.
export function parseKucoin(json: unknown): MarketIntervals {
  const { data } = z.object({ data: z.array(z.object({ symbol: z.string(), fundingRateGranularity: num.nullable() })) }).parse(json);
  return collect(data, (r) => (r.fundingRateGranularity === null ? null : [r.symbol, r.fundingRateGranularity / (HOUR * 1000)]));
}

// HTX: GET https://api.hbdm.com/linear-swap-api/v1/swap_contract_info, settlement_period
// in hours; live swaps only (contract_status 1).
export function parseHtx(json: unknown): MarketIntervals {
  const { data } = z
    .object({
      data: z.array(
        z.object({ contract_code: z.string(), settlement_period: num, business_type: z.string(), contract_status: z.number() })
      ),
    })
    .parse(json);
  return collect(data, (r) => (r.business_type === "swap" && r.contract_status === 1 ? [r.contract_code, r.settlement_period] : null));
}

// BingX: GET https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex, fundingIntervalHours.
export function parseBingx(json: unknown): MarketIntervals {
  const { data } = z.object({ data: z.array(z.object({ symbol: z.string(), fundingIntervalHours: num.optional() })) }).parse(json);
  return collect(data, (r) => (r.fundingIntervalHours === undefined ? null : [r.symbol, r.fundingIntervalHours]));
}

// Phemex: GET https://api.phemex.com/public/products, perpProductsV2 (listed
// USDT-margined only), fundingInterval in seconds; CoinGecko writes BTCUSDT as BTC-PERPUSDT.
export function parsePhemex(json: unknown): MarketIntervals {
  const { data } = z
    .object({
      data: z.object({
        perpProductsV2: z.array(z.object({ symbol: z.string(), fundingInterval: num, status: z.string(), settleCurrency: z.string() })),
      }),
    })
    .parse(json);
  return collect(data.perpProductsV2, (r) => {
    if (r.status !== "Listed" || r.settleCurrency !== "USDT" || !r.symbol.endsWith("USDT")) return null;
    return [`${r.symbol.slice(0, -4)}-PERPUSDT`, r.fundingInterval / HOUR];
  });
}

// WhiteBIT: GET https://whitebit.com/api/v4/public/futures, funding_interval_minutes.
export function parseWhitebit(json: unknown): MarketIntervals {
  const { result } = z
    .object({ result: z.array(z.object({ ticker_id: z.string(), funding_interval_minutes: num.optional() })) })
    .parse(json);
  return collect(result, (r) => (r.funding_interval_minutes === undefined ? null : [r.ticker_id, r.funding_interval_minutes / 60]));
}

// BloFin: GET https://openapi.blofin.com/api/v1/market/funding-rate, fundingInterval
// with its unit ("hour" or "minute").
export function parseBlofin(json: unknown): MarketIntervals {
  const { data } = z
    .object({ data: z.array(z.object({ instId: z.string(), fundingInterval: num, fundingIntervalUnit: z.string() })) })
    .parse(json);
  return collect(data, (r) => {
    const unit = r.fundingIntervalUnit.toLowerCase();
    if (unit === "hour") return [r.instId, r.fundingInterval];
    if (unit === "minute") return [r.instId, r.fundingInterval / 60];
    return null;
  });
}

// Orderly: GET https://api.orderly.org/v1/public/info, funding_period in hours;
// PERP_BTC_USDC is CoinGecko's BTC-PERP.
export function parseOrderly(json: unknown): MarketIntervals {
  const { data } = z.object({ data: z.object({ rows: z.array(z.object({ symbol: z.string(), funding_period: num })) }) }).parse(json);
  return collect(data.rows, (r) => {
    const match = /^PERP_(.+)_USDC$/.exec(r.symbol);
    return match ? [`${match[1]}-PERP`, r.funding_period] : null;
  });
}

// Aster: GET https://fapi.asterdex.com/fapi/v3/fundingInfo, fundingIntervalHours for
// every market. Keyed by Aster's symbol (BTCUSDT); CoinGecko writes BTC-USDT, so
// lookups drop the hyphen (see the venue's intervalSymbol).
export const parseAster = parseBinanceLike;

// Variational Omni: GET …/metadata/v2/stats, listings[].funding.interval_seconds;
// perpetuals only (its swaps pay once per trading day, long and short at
// different rates, so they can't be ranked).
export function parseVariational(json: unknown): MarketIntervals {
  const { listings } = z
    .object({ listings: z.array(z.object({ ticker: z.string(), contract_type: z.string(), funding: z.object({ interval_seconds: num }) })) })
    .parse(json);
  return collect(listings, (l) => (l.contract_type === "perpetual" ? [l.ticker, l.funding.interval_seconds / HOUR] : null));
}

// GRVT: POST https://market-data.grvt.io/full/v1/all_instruments {"is_active":true},
// funding_interval_hours; CoinGecko upper-cases BTC_USDT_Perp (lookups ignore case).
export function parseGrvt(json: unknown): MarketIntervals {
  const { result } = z
    .object({ result: z.array(z.object({ instrument: z.string(), kind: z.string(), funding_interval_hours: num })) })
    .parse(json);
  return collect(result, (r) => (r.kind === "PERPETUAL" ? [r.instrument, r.funding_interval_hours] : null));
}

// ---------------------------------------------------------------------------
// Fetching

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
  return res.json();
}

/** One reader per venue whose funding interval is set per market. */
export const INTERVAL_FETCHERS: Partial<Record<VenueId, () => Promise<MarketIntervals>>> = {
  phoenix: async () => parsePhoenix(await getJson("https://perp-api.phoenix.trade/exchange/markets")),
  "backpack-futures": async () => parseBackpack(await getJson("https://api.backpack.exchange/api/v1/markets")),
  binance_futures: async () => parseBinanceLike(await getJson("https://fapi.binance.com/fapi/v1/fundingInfo")),
  okex_swap: async () => parseOkx(await getJson("https://www.okx.com/api/v5/public/funding-rate?instId=ANY")),
  bybit: async () => parseBybit(await getJson("https://api.bybit.com/v5/market/tickers?category=linear")),
  bitget_futures: async () =>
    parseBitget(await getJson("https://api.bitget.com/api/v2/mix/market/current-fund-rate?productType=usdt-futures")),
  gate_futures: async () => parseGate(await getJson("https://api.gateio.ws/api/v4/futures/usdt/contracts")),
  mxc_futures: async () => {
    const [funding, detail] = await Promise.all([
      getJson("https://contract.mexc.com/api/v1/contract/funding_rate"),
      getJson("https://contract.mexc.com/api/v1/contract/detail"),
    ]);
    return parseMexc(funding, detail);
  },
  kumex: async () => parseKucoin(await getJson("https://api-futures.kucoin.com/api/v1/contracts/active")),
  huobi_dm: async () => parseHtx(await getJson("https://api.hbdm.com/linear-swap-api/v1/swap_contract_info")),
  bingx_futures: async () => parseBingx(await getJson("https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex")),
  phemex_futures: async () => parsePhemex(await getJson("https://api.phemex.com/public/products")),
  whitebit_futures: async () => parseWhitebit(await getJson("https://whitebit.com/api/v4/public/futures")),
  blofin: async () => parseBlofin(await getJson("https://openapi.blofin.com/api/v1/market/funding-rate")),
  aster: async () => parseAster(await getJson("https://fapi.asterdex.com/fapi/v3/fundingInfo")),
  "variational-omni": async () =>
    parseVariational(await getJson("https://omni-client-api.prod.ap-northeast-1.variational.io/metadata/v2/stats")),
  grvt_futures: async () =>
    parseGrvt(
      await getJson("https://market-data.grvt.io/full/v1/all_instruments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ is_active: true }),
      })
    ),
  orderly_network_derivatives_evm: async () => parseOrderly(await getJson("https://api.orderly.org/v1/public/info")),
};
