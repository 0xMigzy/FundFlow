// Which asset a perp trades, across venues that name the same stock
// differently: Backpack AAPL.US_USDC_PERP, Hyperliquid XYZ:AAPL-USD, MEXC
// AAPLSTOCK_USDT and Extended AAPL_24_5-USD are all Apple (CoinGecko rwa_id
// "apple"). CoinGecko's coin_id / rwa_id decide; a ticker without either is
// matched on its normalised base symbol against the RWAs other venues list.

/**
 * A perp's base symbol in one convention: upper case, without a builder-DEX
 * prefix ("XYZ:"), a listing suffix (".US"), MEXC's "STOCK" or Extended's
 * session suffix ("_24_5").
 */
export function normalizeBaseSymbol(indexId: string): string {
  return indexId
    .toUpperCase()
    .replace(/^[A-Z0-9]+:/, "")
    .replace(/\.[A-Z]{1,3}$/, "")
    .replace(/_\d+_\d+$/, "")
    .replace(/(?<=[A-Z0-9]{2})STOCK$/, "");
}

/** Symbols a stock perp may be listed under: the normalised base, and without a trailing X (Kraken's AAPLX). */
export function baseSymbolCandidates(indexId: string): string[] {
  const base = normalizeBaseSymbol(indexId);
  return base.length > 2 && base.endsWith("X") ? [base, base.slice(0, -1)] : [base];
}

/**
 * RWA id per symbol, from tickers that carry an rwa_id (symbol from CoinGecko's
 * RWA list). A symbol two RWAs claim is left out rather than guessed.
 */
export function rwaIdsBySymbol(rwaSymbols: Record<string, string>): Record<string, string> {
  const bySymbol = new Map<string, string | null>();
  for (const [rwaId, symbol] of Object.entries(rwaSymbols)) {
    const key = normalizeBaseSymbol(symbol);
    bySymbol.set(key, bySymbol.has(key) && bySymbol.get(key) !== rwaId ? null : rwaId);
  }
  return Object.fromEntries([...bySymbol].filter((e): e is [string, string] => e[1] !== null));
}

/**
 * The asset key a ticker belongs to: "rwa:<id>" or "coin:<id>" from CoinGecko,
 * else the RWA its normalised base symbol names; null when unknown.
 */
export function assetKeyFor(
  ticker: { coinId: string | null; rwaId: string | null; indexId: string | null },
  rwaBySymbol: Record<string, string>
): string | null {
  if (ticker.rwaId) return `rwa:${ticker.rwaId}`;
  if (ticker.coinId) return `coin:${ticker.coinId}`;
  if (!ticker.indexId) return null;
  for (const candidate of baseSymbolCandidates(ticker.indexId)) {
    const rwaId = rwaBySymbol[candidate];
    if (rwaId) return `rwa:${rwaId}`;
  }
  return null;
}
