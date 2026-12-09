// Phoenix's current funding for every market from its own API, at full
// precision, refreshed with the market data every 2 minutes. Checked 9 Dec 2026
// against CoinGecko for three markets: same rate, same unit.
import { z } from "zod";

import type { IntervalTicker } from "@/lib/funding-intervals";
import { SPOT_PERP_VENUE_ID } from "@/lib/venues";

/** Hourly funding (fraction per hour) per upper-case market symbol. */
export type LiveRates = Record<string, number>;

const num = z.union([z.number(), z.string()]).transform(Number);

// GET https://perp-api.phoenix.trade/v1/markets/stats/latest, current_funding_rate in percent per hour.
export function parsePhoenixStats(json: unknown): LiveRates {
  const { markets } = z.object({ markets: z.array(z.object({ symbol: z.string(), current_funding_rate: num })) }).parse(json);
  return Object.fromEntries(
    markets.filter((m) => Number.isFinite(m.current_funding_rate)).map((m) => [m.symbol.toUpperCase(), m.current_funding_rate / 100])
  );
}

/** Phoenix's current rates, or null when its API doesn't answer (CoinGecko's rates stand). */
export async function fetchPhoenixFunding(): Promise<LiveRates | null> {
  try {
    const res = await fetch("https://perp-api.phoenix.trade/v1/markets/stats/latest", { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`returned ${res.status}`);
    return parsePhoenixStats(await res.json());
  } catch (error) {
    console.error("Funding from Phoenix's API unavailable, using CoinGecko's:", error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Phoenix tickers with Phoenix's own current rate where it has one, as a
 * percentage per the market's interval (CoinGecko's unit); others keep CoinGecko's.
 */
export function withPhoenixFunding(tickers: readonly IntervalTicker[], live: LiveRates | null): IntervalTicker[] {
  return tickers.map((t) => {
    const hourly = t.venueId === SPOT_PERP_VENUE_ID ? live?.[t.symbol.toUpperCase()] : undefined;
    return hourly === undefined ? t : { ...t, fundingRatePercent: hourly * 100 * t.fundingIntervalHours };
  });
}
