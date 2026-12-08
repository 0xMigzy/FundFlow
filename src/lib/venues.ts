// Solana perp venues FundFlow scans. Funding, prices and logos come from the
// CoinGecko API; the facts below are venue rules CoinGecko does not report.
//
// Funding unit: CoinGecko's `funding_rate` is a percentage per the venue's own
// quoting interval (checked against Binance's 8h and Pacifica's 1h APIs). For
// these four venues it is per hour:
// - Phoenix quotes an 8h rate F and settles F/8 hourly. CoinGecko and Phoenix's
//   history API report the hourly settlement (its site shows "1h Funding").
//   https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate.md
// - Pacifica: hourly. https://docs.pacifica.fi/trading-on-pacifica/funding-rates.md
//   CoinGecko reports Pacifica's predicted next rate (`next_funding_rate`).
// - BULK: hourly, default interest 0.125 bps/h. https://docs.bulk.trade/bulk-exchange/funding.md
// - GMTrade (GMX V2 on Solana): "percent per hour".
//   https://docs.gmx.io/docs/api/gmx-api/get-solana-pairs/
//
// Funding history, checked 8 Dec 2026 with live calls; the latest point matched
// the rate each venue's own trade page showed (Phoenix "1h Funding 0.0013%",
// Pacifica 0.0012%, BULK 0.00099%):
// - Phoenix: GET https://perp-api.phoenix.trade/v1/funding/{symbol}/rates
//   (fundingRatePercentage, percent per hour; timestamp in unix seconds, although
//   the docs say ISO 8601). https://docs.phoenix.trade/api/exchange/get-funding-rate-history.md
// - Pacifica: GET https://api.pacifica.fi/api/v1/funding_rate/history?symbol=…
//   (funding_rate, fraction per hour; created_at in ms; newest first).
//   https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-historical-funding.md
// - BULK: GET https://portfolio-api.bulk.trade/v1/markets/{symbol}/funding-rates
//   (fundingRate, fraction per hour; observedAt RFC 3339).
//   https://docs.bulk.trade/api-reference/getHistoricalFundingRates.md
// - GMTrade has no public funding history (its developer docs cover builder fees
//   only; GMX's /pairs/solana is current rates only). FundFlow records its own
//   hourly CoinGecko snapshots in Turso and shows "Building history" until 7 days exist.
//
// Taker fees are the base tier (no volume discount), checked 8 Dec 2026:
// - Phoenix 3.5 bps: https://perp-api.phoenix.trade/exchange/markets (takerFee 0.00035)
// - Pacifica 4 bps: https://api.pacifica.fi/api/v1/info/fees (level 0 taker 0.0004)
// - BULK 3.5 bps: https://docs.bulk.trade/bulk-exchange/fees.md (crypto tier 1)
// - GMTrade 4 bps open/close: https://docs.gmtrade.xyz/about/trading_fees_and_rebates/

export type VenueId = "phoenix" | "pacifica" | "gmx-perpetuals-v2-solana" | "bulk";

/** Where a venue's funding history comes from. */
export type HistorySource = { kind: "api"; endpoint: string; docs: string } | { kind: "snapshots" };

export type Venue = {
  /** CoinGecko derivatives exchange id. */
  id: VenueId;
  /** Brand name shown in the app. */
  name: string;
  /** Hours covered by one CoinGecko `funding_rate` value. */
  fundingIntervalHours: number;
  /** Base-tier taker fee per trade, in basis points. */
  takerFeeBps: number;
  /**
   * Shorts also pay a borrow fee CoinGecko doesn't report, so net figures for
   * this venue would be overstated; it is left out of hedge picks.
   */
  hasBorrowFee: boolean;
  history: HistorySource;
};

export const SOLANA_VENUES: readonly Venue[] = [
  {
    id: "phoenix",
    name: "Phoenix",
    fundingIntervalHours: 1,
    takerFeeBps: 3.5,
    hasBorrowFee: false,
    history: {
      kind: "api",
      endpoint: "https://perp-api.phoenix.trade/v1/funding/{symbol}/rates",
      docs: "https://docs.phoenix.trade/api/exchange/get-funding-rate-history.md",
    },
  },
  {
    id: "pacifica",
    name: "Pacifica",
    fundingIntervalHours: 1,
    takerFeeBps: 4,
    hasBorrowFee: false,
    history: {
      kind: "api",
      endpoint: "https://api.pacifica.fi/api/v1/funding_rate/history",
      docs: "https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-historical-funding.md",
    },
  },
  {
    id: "gmx-perpetuals-v2-solana",
    name: "GMTrade",
    fundingIntervalHours: 1,
    takerFeeBps: 4,
    hasBorrowFee: true,
    history: { kind: "snapshots" },
  },
  {
    id: "bulk",
    name: "BULK",
    fundingIntervalHours: 1,
    takerFeeBps: 3.5,
    hasBorrowFee: false,
    history: {
      kind: "api",
      endpoint: "https://portfolio-api.bulk.trade/v1/markets/{symbol}/funding-rates",
      docs: "https://docs.bulk.trade/api-reference/getHistoricalFundingRates.md",
    },
  },
];

export const SOLANA_VENUE_IDS = SOLANA_VENUES.map((v) => v.id);

/** Identifies one venue market in stored history, snapshots and spot rows. */
export const historyKey = (venueId: string, symbol: string) => `${venueId}|${symbol}`;

export function venueById(id: string): Venue | undefined {
  return SOLANA_VENUES.find((v) => v.id === id);
}

const PACIFICA_SUFFIX = "-PERP_USDC";

/** The venue's own symbol for its funding history API; null when the venue has none. */
export function historySymbol(venueId: string, coingeckoSymbol: string): string | null {
  if (venueById(venueId)?.history.kind !== "api") return null;
  return venueId === "pacifica" ? coingeckoSymbol.replace(PACIFICA_SUFFIX, "") : coingeckoSymbol;
}

/** The market's trade page on the venue (checked 8 Dec 2026). */
export function marketUrl(venueId: string, coingeckoSymbol: string): string {
  switch (venueId) {
    case "phoenix":
      return `https://www.phoenix.trade/${encodeURIComponent(coingeckoSymbol)}`;
    case "pacifica":
      return `https://app.pacifica.fi/trade/${encodeURIComponent(coingeckoSymbol.replace(PACIFICA_SUFFIX, ""))}`;
    case "bulk":
      return `https://app.bulk.trade/trade/${encodeURIComponent(coingeckoSymbol)}`;
    default: {
      // GMTrade pools look like "SOL/USD[USDC-USDC]"; its pages are /trade/SOL-USD.
      const pair = coingeckoSymbol.split("[")[0].replace("/", "-");
      return `https://gmtrade.xyz/trade/${encodeURIComponent(pair)}`;
    }
  }
}

// Hedge sizes and hold used for the estimates (design methodology).
export const SPOT_PERP_SIZE_USD = 1_000;
export const PERP_PERP_SIZE_USD = 10_000;
export const HOLD_DAYS = 7;
