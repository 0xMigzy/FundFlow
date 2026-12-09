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

/**
 * Wallets the connect list shows, by their Wallet Standard name. Mobile Wallet
 * Adapter is how Android browsers reach these same wallet apps.
 */
const ALLOWED_WALLET_NAMES: ReadonlySet<string> = new Set(["Phantom", "Solflare", "Backpack", "Mobile Wallet Adapter"]);

export function isAllowedWallet(name: string): boolean {
  return ALLOWED_WALLET_NAMES.has(name);
}

export const PHANTOM_DOWNLOAD_URL = "https://phantom.com/download";

/**
 * What "Connect wallet" does: open the wallet list when an allowed wallet can
 * connect here, offer to open the page in a wallet app on iOS, else offer to install Phantom.
 * `readyState` is the wallet adapter's ("Installed", "Loadable", "NotDetected"…).
 */
export function connectAction(
  wallets: readonly { name: string; readyState: string }[],
  ios: boolean
): "modal" | "open-in-wallet" | "install-phantom" {
  const allowed = wallets.filter((w) => isAllowedWallet(w.name));
  if (allowed.some((w) => w.readyState === "Installed")) return "modal";
  if (ios) return "open-in-wallet";
  if (allowed.some((w) => w.readyState === "Loadable")) return "modal";
  return "install-phantom";
}
