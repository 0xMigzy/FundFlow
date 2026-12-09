import { describe, expect, it } from "vitest";

import { connectAction, isAllowedWallet, isIos, PHANTOM_DOWNLOAD_URL, shortAddress, walletBrowseLinks } from "./wallet";

describe("shortAddress", () => {
  it("keeps the first and last four characters", () => {
    expect(shortAddress("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU")).toBe("7xKX…gAsU");
  });
});

describe("walletBrowseLinks", () => {
  it("opens the current page inside Phantom and Solflare", () => {
    const links = walletBrowseLinks("https://fundflow-sol.vercel.app/spot-perp?view=pro", "https://fundflow-sol.vercel.app");
    expect(links).toEqual([
      {
        name: "Phantom",
        href: "https://phantom.app/ul/browse/https%3A%2F%2Ffundflow-sol.vercel.app%2Fspot-perp%3Fview%3Dpro?ref=https%3A%2F%2Ffundflow-sol.vercel.app",
      },
      {
        name: "Solflare",
        href: "https://solflare.com/ul/v1/browse/https%3A%2F%2Ffundflow-sol.vercel.app%2Fspot-perp%3Fview%3Dpro?ref=https%3A%2F%2Ffundflow-sol.vercel.app",
      },
    ]);
  });
});

describe("isIos", () => {
  const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

  it("detects iPhones and iPads, including iPads that report a Mac", () => {
    expect(isIos({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: MAC, maxTouchPoints: 5 })).toBe(true);
  });

  it("leaves out Macs and Android", () => {
    expect(isIos({ userAgent: MAC, maxTouchPoints: 0 })).toBe(false);
    expect(isIos({ userAgent: ANDROID, maxTouchPoints: 5 })).toBe(false);
  });
});

describe("isAllowedWallet", () => {
  it("keeps Phantom, Solflare, Backpack and Android's Mobile Wallet Adapter", () => {
    for (const name of ["Phantom", "Solflare", "Backpack", "Mobile Wallet Adapter"]) expect(isAllowedWallet(name)).toBe(true);
  });

  it("hides MetaMask and any other wallet", () => {
    for (const name of ["MetaMask", "Coinbase Wallet", "phantom", "Phantom Wallet"]) expect(isAllowedWallet(name)).toBe(false);
  });
});

describe("connectAction", () => {
  const w = (name: string, readyState: string) => ({ name, readyState });

  it("opens the wallet list when an allowed wallet is installed", () => {
    expect(connectAction([w("MetaMask", "Installed"), w("Solflare", "Installed")], false)).toBe("modal");
    expect(connectAction([w("Backpack", "Installed")], true)).toBe("modal");
  });

  it("offers Install Phantom when only hidden wallets are installed", () => {
    expect(connectAction([w("MetaMask", "Installed")], false)).toBe("install-phantom");
    expect(connectAction([], false)).toBe("install-phantom");
  });

  it("offers to open the page in a wallet app on iOS", () => {
    expect(connectAction([w("MetaMask", "Installed")], true)).toBe("open-in-wallet");
  });

  it("lists Mobile Wallet Adapter on Android, where it is loadable rather than installed", () => {
    expect(connectAction([w("Mobile Wallet Adapter", "Loadable")], false)).toBe("modal");
  });

  it("links Phantom's official download page", () => {
    expect(PHANTOM_DOWNLOAD_URL).toBe("https://phantom.com/download");
  });
});
