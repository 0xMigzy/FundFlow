// Current funding on the four Solana venues, from each venue's own API (one
// call per venue for every market), so their markets use the venue's
// full-precision rate. Checked 9 Dec 2026 against CoinGecko for three markets
// each: same rate, same unit.
import { z } from "zod";

import type { IntervalTicker } from "@/lib/funding-intervals";
import type { VenueId } from "@/lib/venues";

/** Hourly funding (fraction per hour) per upper-case market key. */
export type LiveRates = Record<string, number>;

const num = z.union([z.number(), z.string()]).transform(Number);
const upper = (rows: readonly [string, number][]): LiveRates =>
  Object.fromEntries(rows.filter(([, r]) => Number.isFinite(r)).map(([s, r]) => [s.toUpperCase(), r]));

// Phoenix: GET https://perp-api.phoenix.trade/v1/markets/stats/latest,
// current_funding_rate in percent per hour.
export function parsePhoenixStats(json: unknown): LiveRates {
  const { markets } = z.object({ markets: z.array(z.object({ symbol: z.string(), current_funding_rate: num })) }).parse(json);
  return upper(markets.map((m) => [m.symbol, m.current_funding_rate / 100]));
}

/** Phoenix's mark price per upper-case symbol, from the same stats response. */
export function parsePhoenixMarks(json: unknown): Record<string, number> {
  const { markets } = z.object({ markets: z.array(z.object({ symbol: z.string(), mark_price: num })) }).parse(json);
  return upper(markets.map((m) => [m.symbol, m.mark_price]));
}

/** Phoenix's mark prices, for the entry-basis check; refreshed every 10 minutes by the caller's cache. */
export async function fetchPhoenixMarks(): Promise<Record<string, number>> {
  const res = await fetch(SOURCES.phoenix!.url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`Phoenix stats returned ${res.status}`);
  return parsePhoenixMarks(await res.json());
}

/** Phoenix's current funding per upper-case symbol (fraction per hour), read now (never cached): the hedge routes' re-check before signing. */
export async function fetchPhoenixFunding(): Promise<LiveRates> {
  const res = await fetch(SOURCES.phoenix!.url, { signal: AbortSignal.timeout(8_000), cache: "no-store" });
  if (!res.ok) throw new Error(`Phoenix stats returned ${res.status}`);
  return parsePhoenixStats(await res.json());
}

// Pacifica: GET https://api.pacifica.fi/api/v1/info/prices, a fraction per hour,
// positive = longs pay shorts (https://docs.pacifica.fi/trading-on-pacifica/funding-rates.md).
// `funding` is used, not `next_funding`: docs.pacifica.fi/api-documentation/api/rest-api/markets/get-prices.md
// define `funding` as the rate of the funding epoch (hour) just past and `next_funding` as a
// running TWAP estimate that moves every 5 s until settlement. `funding` is a fixed rate,
// like the settled hours stored as history, so a market's current rate and its history
// never mix an estimate with settled hours.
// Keyed like CoinGecko's symbol ("BTC" → "BTC-PERP_USDC", upper case).
export function parsePacificaPrices(json: unknown): LiveRates {
  const { data } = z.object({ data: z.array(z.object({ symbol: z.string(), funding: num })) }).parse(json);
  return upper(data.map((m) => [`${m.symbol}-PERP_USDC`, m.funding]));
}

// BULK: GET https://mainnet-api1.bulk.trade/api/v1/stats, funding.rates[symbol].current
// as a fraction per hour (the response is cached by BULK for up to 10 minutes).
export function parseBulkStats(json: unknown): LiveRates {
  const { funding } = z.object({ funding: z.object({ rates: z.record(z.string(), z.object({ current: num })) }) }).parse(json);
  return upper(Object.entries(funding.rates).map(([s, r]) => [s, r.current]));
}

// Backpack: GET https://api.backpack.exchange/api/v1/markPrices, fundingRate as a
// fraction per hour for the hour in progress; perps only.
export function parseBackpackMarkPrices(json: unknown): LiveRates {
  const rows = z.array(z.object({ symbol: z.string(), fundingRate: num.optional() })).parse(json);
  return upper(rows.flatMap((r) => (r.symbol.endsWith("_PERP") && r.fundingRate !== undefined ? [[r.symbol, r.fundingRate] as [string, number]] : [])));
}

/** The key a CoinGecko symbol has in its venue's rates: the same symbol, upper case. */
export function liveRateKey(coingeckoSymbol: string): string {
  return coingeckoSymbol.toUpperCase();
}

const SOURCES: Partial<Record<VenueId, { url: string; parse: (json: unknown) => LiveRates }>> = {
  phoenix: { url: "https://perp-api.phoenix.trade/v1/markets/stats/latest", parse: parsePhoenixStats },
  pacifica: { url: "https://api.pacifica.fi/api/v1/info/prices", parse: parsePacificaPrices },
  bulk: { url: "https://mainnet-api1.bulk.trade/api/v1/stats", parse: parseBulkStats },
  "backpack-futures": { url: "https://api.backpack.exchange/api/v1/markPrices", parse: parseBackpackMarkPrices },
};

export type SolanaFunding = {
  rates: Partial<Record<VenueId, LiveRates>>;
  /** Unix ms when each venue's API answered; a venue that didn't is absent. */
  fetchedAt: Partial<Record<VenueId, number>>;
};

/** Each Solana venue's current rates; a venue that doesn't answer is left out (its CoinGecko rates stand). */
export async function fetchSolanaFunding(): Promise<SolanaFunding> {
  const result: SolanaFunding = { rates: {}, fetchedAt: {} };
  await Promise.all(
    (Object.entries(SOURCES) as [VenueId, NonNullable<(typeof SOURCES)[VenueId]>][]).map(async ([venueId, source]) => {
      try {
        const res = await fetch(source.url, { signal: AbortSignal.timeout(8_000) });
        if (!res.ok) throw new Error(`returned ${res.status}`);
        const json: unknown = await res.json();
        result.fetchedAt[venueId] = Date.now();
        result.rates[venueId] = source.parse(json);
      } catch (error) {
        delete result.fetchedAt[venueId];
        console.error(`Funding from ${venueId}'s API unavailable, using CoinGecko's:`, error instanceof Error ? error.message : error);
      }
    })
  );
  return result;
}

/**
 * Tickers with the venue's own current rate where it has one, as a percentage
 * per the market's interval (CoinGecko's unit); others keep CoinGecko's.
 */
export function withVenueFunding(tickers: readonly IntervalTicker[], live: Partial<Record<string, LiveRates>>): IntervalTicker[] {
  return tickers.map((t) => {
    const hourly = live[t.venueId]?.[liveRateKey(t.symbol)];
    return hourly === undefined ? t : { ...t, fundingRatePercent: hourly * 100 * t.fundingIntervalHours };
  });
}
