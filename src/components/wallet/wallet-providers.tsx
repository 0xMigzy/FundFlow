"use client";

import { useCallback, useEffect, useMemo } from "react";
import type { Adapter, WalletError } from "@solana/wallet-adapter-base";
import { ConnectionProvider, useWallet, WalletContext, WalletProvider } from "@solana/wallet-adapter-react";
import { useWalletModal, WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { toast } from "sonner";

import { isAllowedWallet } from "@/lib/wallet";

// No adapters to bundle: Wallet Standard wallets (Phantom, Solflare, Backpack…)
// register themselves, and WalletProvider adds Mobile Wallet Adapter on Android.
const WALLETS: Adapter[] = [];

/**
 * The stock wallet modal names its dialog after a title without an id, has an
 * unlabelled close button and leaves focus behind it. Fix all three once it renders.
 */
function WalletModalAccessibility() {
  const { visible } = useWalletModal();
  useEffect(() => {
    if (!visible) return;
    const fix = () => {
      const modal = document.querySelector<HTMLElement>(".wallet-adapter-modal");
      if (!modal) return false;
      modal.querySelector(".wallet-adapter-modal-title")?.setAttribute("id", "wallet-adapter-modal-title");
      modal.querySelector(".wallet-adapter-modal-button-close")?.setAttribute("aria-label", "Close");
      const first = modal.querySelector<HTMLElement>(".wallet-adapter-modal-list .wallet-adapter-button, .wallet-adapter-modal-list-more");
      (first ?? modal.querySelector<HTMLElement>(".wallet-adapter-modal-button-close"))?.focus();
      return true;
    };
    if (fix()) return;
    const observer = new MutationObserver(() => {
      if (fix()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [visible]);
  return null;
}

/** Re-provides the wallet context with only the wallets FundFlow lists (no MetaMask), for the modal and the app. */
function AllowedWallets({ children }: { children: React.ReactNode }) {
  const context = useWallet();
  const wallets = useMemo(() => context.wallets.filter((w) => isAllowedWallet(w.adapter.name)), [context.wallets]);
  const value = useMemo(() => ({ ...context, wallets }), [context, wallets]);
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

/** Solana connection (through our /api/rpc proxy) and wallet state for the whole app. */
export function WalletProviders({ children }: { children: React.ReactNode }) {
  // Connection needs an absolute URL. The server render never sends requests, so its value is a placeholder.
  const endpoint = useMemo(
    () => (typeof window === "undefined" ? "http://localhost/api/rpc" : `${window.location.origin}/api/rpc`),
    []
  );
  const onError = useCallback((error: WalletError) => {
    // Closing the wallet's prompt isn't an error worth a toast.
    if (error.name === "WalletConnectionError" && /reject/i.test(error.message)) return;
    toast.error(error.message || "The wallet couldn't connect.");
  }, []);

  return (
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={WALLETS} autoConnect onError={onError}>
        <AllowedWallets>
          <WalletModalProvider>
            <WalletModalAccessibility />
            {children}
          </WalletModalProvider>
        </AllowedWallets>
      </WalletProvider>
    </ConnectionProvider>
  );
}
