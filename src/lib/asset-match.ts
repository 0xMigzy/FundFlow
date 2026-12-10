// Which asset a perp trades. Two markets count as the same asset only when CoinGecko gives them
// the same id: the same rwa_id for stocks, ETFs and commodities (Backpack
// META.US_USDC_PERP and Kraken PF_METAXUSD are both "meta-platforms"), else
// the same coin_id. A ticker without either is never matched on its symbol:
// META the stock and METADAO the coin share letters, not an asset.

/** "rwa:<id>" or "coin:<id>" from CoinGecko's ids; null when CoinGecko gives the ticker neither. */
export function assetKeyFor(ticker: { coinId: string | null; rwaId: string | null }): string | null {
  if (ticker.rwaId) return `rwa:${ticker.rwaId}`;
  if (ticker.coinId) return `coin:${ticker.coinId}`;
  return null;
}
