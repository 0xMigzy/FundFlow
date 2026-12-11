"use client";

import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { cn } from "cn";

import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";

/** One-click hedges need FundFlow's Phoenix lookup table (set up on /dev/lut). */
export const ONE_CLICK_READY = Boolean(process.env.NEXT_PUBLIC_PHOENIX_LUT);

const ACTION = cn(
  // Same box as TradeLink: 38px on desktop, 44px on phones.
  "inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg px-3 font-medium whitespace-nowrap max-sm:min-h-11"
);

/**
 * The row's one-click action: Hedge for a wallet Phoenix has activated; a link
 * to Phoenix for one it hasn't; Hedge opens the wallet picker when none is connected.
 */
export function HedgeButton({
  symbol,
  activation,
  disabled,
  onHedge,
  label = "Hedge",
  variant = "primary",
}: {
  symbol: string;
  activation: Activation;
  disabled: boolean;
  onHedge: () => void;
  /** The visible words; screen readers also hear the coin and "in one click". */
  label?: string;
  /** "primary" (purple) only for a page's single main button; table rows use "outline". */
  variant?: "primary" | "outline";
}) {
  const { setVisible } = useWalletModal();
  if (activation === "inactive") {
    return (
      <a
        href={PHOENIX_ACTIVATE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(ACTION, "border border-input text-[13px] hover:bg-muted")}
      >
        Activate on Phoenix first
        <span className="sr-only"> to hedge {symbol} in one click (opens in a new tab)</span>
        <span aria-hidden="true">↗</span>
      </a>
    );
  }
  return (
    <button
      type="button"
      disabled={disabled || activation === "checking"}
      aria-busy={activation === "checking"}
      onClick={activation === "disconnected" ? () => setVisible(true) : onHedge}
      className={cn(
        ACTION,
        variant === "primary" ? "bg-primary text-primary-foreground hover:bg-primary/90" : "border border-input hover:bg-muted",
        "disabled:opacity-50"
      )}
    >
      <span>
        {label}
        <span className="sr-only"> {symbol} in one click{activation === "disconnected" ? ", connect a wallet first" : ""}</span>
      </span>
    </button>
  );
}
