// Solana perp venues FundFlow scans. Funding, prices and logos come from the
// CoinGecko API; the facts below are venue rules CoinGecko does not report.
//
// Funding unit: CoinGecko's `funding_rate` is a percentage per the market's own
// funding interval (checked against Binance's 8h and Pacifica's 1h APIs):
// - Phoenix sets the interval per market: GET https://perp-api.phoenix.trade/exchange/markets
//   (`fundingIntervalSeconds`). It quotes the rate over an 8h `fundingPeriodSeconds`
//   and settles each interval. On 9 Dec 2026 all 115 markets (crypto, equities such
//   as TSLA and NVDA, commodities such as GOLD) settled every 3600s; CoinGecko's
//   rate and Phoenix's history matched that hourly settlement. The cron stores each
//   market's interval (src/lib/funding-intervals.ts).
//   https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate.md
// - Pacifica: hourly. https://docs.pacifica.fi/trading-on-pacifica/funding-rates.md
//   CoinGecko reports Pacifica's predicted next rate (`next_funding_rate`).
// - BULK: hourly, default interest 0.125 bps/h. https://docs.bulk.trade/bulk-exchange/funding.md
//
// Funding history, checked 8 Dec 2026 with live calls; the latest point matched
// the rate each venue's own trade page showed (Phoenix "1h Funding 0.0013%",
// Pacifica 0.0012%, BULK 0.00099%):
// - Phoenix: GET https://perp-api.phoenix.trade/v1/funding/{symbol}/rates
//   (fundingRatePercentage, percent per settlement; timestamp in unix seconds,
//   although the docs say ISO 8601). https://docs.phoenix.trade/api/exchange/get-funding-rate-history.md
// - Pacifica: GET https://api.pacifica.fi/api/v1/funding_rate/history?symbol=…
//   (funding_rate, fraction per hour; created_at in ms; newest first).
//   https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-historical-funding.md
// - BULK: GET https://portfolio-api.bulk.trade/v1/markets/{symbol}/funding-rates
//   (fundingRate, fraction per hour; observedAt RFC 3339).
//   https://docs.bulk.trade/api-reference/getHistoricalFundingRates.md
//
// Taker fees are the base tier (no volume discount), checked 8 Dec 2026:
// - Phoenix 3.5 bps: https://perp-api.phoenix.trade/exchange/markets (takerFee 0.00035)
// - Pacifica 4 bps: https://api.pacifica.fi/api/v1/info/fees (level 0 taker 0.0004)
// - BULK 3.5 bps: https://docs.bulk.trade/bulk-exchange/fees.md (crypto tier 1)

export type VenueId = "phoenix" | "pacifica" | "bulk";

export type Venue = {
  /** CoinGecko derivatives exchange id. */
  id: VenueId;
  /** Brand name shown in the app. */
  name: string;
  /** Hours covered by one CoinGecko `funding_rate` value; null when it's set per market (Phoenix). */
  fundingIntervalHours: number | null;
  /** Base-tier taker fee per trade, in basis points. */
  takerFeeBps: number;
  /** The venue's public funding history API (see above). */
  history: { endpoint: string; docs: string };
};

export const SOLANA_VENUES: readonly Venue[] = [
  {
    id: "phoenix",
    name: "Phoenix",
    fundingIntervalHours: null,
    takerFeeBps: 3.5,
    history: {
      endpoint: "https://perp-api.phoenix.trade/v1/funding/{symbol}/rates",
      docs: "https://docs.phoenix.trade/api/exchange/get-funding-rate-history.md",
    },
  },
  {
    id: "pacifica",
    name: "Pacifica",
    fundingIntervalHours: 1,
    takerFeeBps: 4,
    history: {
      endpoint: "https://api.pacifica.fi/api/v1/funding_rate/history",
      docs: "https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-historical-funding.md",
    },
  },
  {
    id: "bulk",
    name: "BULK",
    fundingIntervalHours: 1,
    takerFeeBps: 3.5,
    history: {
      endpoint: "https://portfolio-api.bulk.trade/v1/markets/{symbol}/funding-rates",
      docs: "https://docs.bulk.trade/api-reference/getHistoricalFundingRates.md",
    },
  },
];

export const SOLANA_VENUE_IDS = SOLANA_VENUES.map((v) => v.id);

/** Spot + perp hedges short on Phoenix and buy the spot leg on Jupiter. */
export const SPOT_PERP_VENUE_ID: VenueId = "phoenix";

/** Identifies one venue market in stored history, snapshots and spot rows. */
export const historyKey = (venueId: string, symbol: string) => `${venueId}|${symbol}`;

export function venueById(id: string): Venue | undefined {
  return SOLANA_VENUES.find((v) => v.id === id);
}

const PACIFICA_SUFFIX = "-PERP_USDC";

/** The venue's own symbol for its funding history API. */
export function historySymbol(venueId: VenueId, coingeckoSymbol: string): string {
  return venueId === "pacifica" ? coingeckoSymbol.replace(PACIFICA_SUFFIX, "") : coingeckoSymbol;
}

/** The market's trade page on the venue (checked 8 Dec 2026). */
export function marketUrl(venueId: VenueId, coingeckoSymbol: string): string {
  switch (venueId) {
    case "phoenix":
      return `https://www.phoenix.trade/${encodeURIComponent(coingeckoSymbol)}`;
    case "pacifica":
      return `https://app.pacifica.fi/trade/${encodeURIComponent(coingeckoSymbol.replace(PACIFICA_SUFFIX, ""))}`;
    case "bulk":
      return `https://app.bulk.trade/trade/${encodeURIComponent(coingeckoSymbol)}`;
  }
}

// Hedge sizes and hold used for the estimates (design methodology).
export const SPOT_PERP_SIZE_USD = 1_000;
export const PERP_PERP_SIZE_USD = 10_000;
export const HOLD_DAYS = 7;
