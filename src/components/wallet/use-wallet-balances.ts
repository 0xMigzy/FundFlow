"use client";

import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";

import { lamportsToSol, sumTokenUnits } from "@/lib/math";
import { USDC_DECIMALS, USDC_MINT } from "@/lib/wallet";

const REFRESH_MS = 60_000;

export type WalletBalances =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; sol: number; usdc: number };

type Loaded = { owner: string; balances: WalletBalances };

/** SOL and USDC balances of `owner`, read through /api/rpc and refreshed every minute while the page is visible. */
export function useWalletBalances(owner: PublicKey | null): WalletBalances {
  const { connection } = useConnection();
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    const key = owner.toBase58();
    const load = async () => {
      if (document.hidden) return;
      try {
        const [lamports, tokens] = await Promise.all([
          connection.getBalance(owner),
          connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(USDC_MINT) }),
        ]);
        const raw = tokens.value.map((a) => String(a.account.data.parsed.info.tokenAmount.amount));
        if (!cancelled) {
          setLoaded({ owner: key, balances: { status: "ready", sol: lamportsToSol(lamports), usdc: sumTokenUnits(raw, USDC_DECIMALS) } });
        }
      } catch {
        // Keep showing the last balances if we had them.
        if (!cancelled) setLoaded((prev) => (prev?.owner === key && prev.balances.status === "ready" ? prev : { owner: key, balances: { status: "error" } }));
      }
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [connection, owner]);

  if (!owner || loaded?.owner !== owner.toBase58()) return { status: "loading" };
  return loaded.balances;
}
