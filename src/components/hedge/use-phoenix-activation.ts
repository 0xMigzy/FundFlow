"use client";

import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";

export type Activation = "disconnected" | "checking" | "activated" | "inactive" | "unknown";

/** Whether Phoenix lets the connected wallet deposit and open positions (one-click hedges need it). */
export function usePhoenixActivation(): Activation {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const [result, setResult] = useState<{ wallet: string; activation: Activation } | null>(null);

  useEffect(() => {
    if (!wallet) return;
    const controller = new AbortController();
    fetch(`/api/phoenix/trader?wallet=${wallet}`, { signal: controller.signal })
      .then(async (res) => {
        const body: unknown = await res.json();
        const activated = res.ok && typeof body === "object" && body !== null && "activated" in body ? body.activated : null;
        setResult({ wallet, activation: activated === true ? "activated" : activated === false ? "inactive" : "unknown" });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ wallet, activation: "unknown" });
        if (!(error instanceof DOMException)) console.error("Phoenix activation check failed:", error);
      });
    return () => controller.abort();
  }, [wallet]);

  if (!wallet) return "disconnected";
  return result?.wallet === wallet ? result.activation : "checking";
}
