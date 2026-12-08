// Wallet helpers safe for the browser. FundFlow only ever reads a public key;
// signing happens in the user's wallet.

/** USDC on Solana (Circle). */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;

/** "7xKXtg2C…TZRuJosgAsU" → "7xKX…gAsU". */
export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** iPhone or iPad (iPadOS reports a Mac user agent, but with touch). */
export function isIos({ userAgent, maxTouchPoints }: { userAgent: string; maxTouchPoints: number }): boolean {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

/**
 * Universal links that open `url` in a wallet's in-app browser, where the wallet
 * is available to the page. For iOS, where Safari has no wallet extensions.
 */
export function walletBrowseLinks(url: string, origin: string): { name: string; href: string }[] {
  const page = encodeURIComponent(url);
  const ref = encodeURIComponent(origin);
  return [
    { name: "Phantom", href: `https://phantom.app/ul/browse/${page}?ref=${ref}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${page}?ref=${ref}` },
  ];
}
