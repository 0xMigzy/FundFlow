// Solana perp venues FundFlow scans. Funding, prices and logos come from the
// CoinGecko API; the facts below are venue rules CoinGecko does not report.
//
// Funding unit: CoinGecko's `funding_rate` is a percentage per the venue's own
// quoting interval (checked against Binance's 8h and Pacifica's 1h APIs). For
// these four venues it is per hour:
// - Phoenix quotes an 8h rate F and settles F/8 hourly; CoinGecko's Phoenix values
//   sit at the hourly baseline (crypto F = 0.01%/8h → 0.00125%/h).
//   https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate.md
// - Pacifica: hourly. https://docs.pacifica.fi/trading-on-pacifica/funding-rates.md
// - BULK: hourly, default interest 0.125 bps/h. https://docs.bulk.trade/bulk-exchange/funding.md
// - GMTrade (GMX V2 on Solana): "percent per hour".
//   https://docs.gmx.io/docs/api/gmx-api/get-solana-pairs/
//
// Taker fees are the base tier (no volume discount), checked 8 Dec 2026:
// - Phoenix 3.5 bps: https://perp-api.phoenix.trade/exchange/markets (takerFee 0.00035)
// - Pacifica 4 bps: https://api.pacifica.fi/api/v1/info/fees (level 0 taker 0.0004)
// - BULK 3.5 bps: https://docs.bulk.trade/bulk-exchange/fees.md (crypto tier 1)
// - GMTrade 4 bps open/close: https://docs.gmtrade.xyz/about/trading_fees_and_rebates/

export type VenueId = "phoenix" | "pacifica" | "gmx-perpetuals-v2-solana" | "bulk";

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
};

export const SOLANA_VENUES: readonly Venue[] = [
  { id: "phoenix", name: "Phoenix", fundingIntervalHours: 1, takerFeeBps: 3.5, hasBorrowFee: false },
  { id: "pacifica", name: "Pacifica", fundingIntervalHours: 1, takerFeeBps: 4, hasBorrowFee: false },
  {
    id: "gmx-perpetuals-v2-solana",
    name: "GMTrade",
    fundingIntervalHours: 1,
    takerFeeBps: 4,
    hasBorrowFee: true,
  },
  { id: "bulk", name: "BULK", fundingIntervalHours: 1, takerFeeBps: 3.5, hasBorrowFee: false },
];

export const SOLANA_VENUE_IDS = SOLANA_VENUES.map((v) => v.id);

export function venueById(id: string): Venue | undefined {
  return SOLANA_VENUES.find((v) => v.id === id);
}

// Hedge sizes and hold used for the estimates on Discover (design methodology).
export const SPOT_PERP_SIZE_USD = 1_000;
export const PERP_PERP_SIZE_USD = 10_000;
export const HOLD_DAYS = 7;

// A market must have at least this much open interest and 24h volume to be
// suggested; thinner books show extreme funding that can't be traded at size.
export const MIN_OPEN_INTEREST_USD = 100_000;
export const MIN_VOLUME_24H_USD = 100_000;
