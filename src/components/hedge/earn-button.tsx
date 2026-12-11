"use client";

import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { cn } from "cn";

import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";

/** Earn builds its Phoenix steps with FundFlow's Phoenix lookup table (set up on /dev/lut). */
export const ONE_CLICK_READY = Boolean(process.env.NEXT_PUBLIC_PHOENIX_LUT);

/** The Earn ticket's full-width main button: 44px everywhere. */
const ACTION = "inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-lg px-4 font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * The ticket's action: Earn for a wallet Phoenix has activated; a link to Phoenix for one it hasn't;
 * Connect wallet opens the wallet picker when none is connected.
 */
export function EarnButton({
  symbol,
  activation,
  onEarn,
  disabled = false,
}: {
  symbol: string;
  activation: Activation;
  onEarn: () => void;
  /** The ticket's choices can't be signed yet (no valid amount). */
  disabled?: boolean;
}) {
  const { setVisible } = useWalletModal();
  if (activation === "inactive") {
    return (
      <a
        href={PHOENIX_ACTIVATE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(ACTION, "border border-input hover:bg-muted")}
      >
        Activate on Phoenix first
        <span className="sr-only"> to earn on {symbol} (opens in a new tab)</span>
        <span aria-hidden="true">↗</span>
      </a>
    );
  }
  const connect = activation === "disconnected";
  return (
    <button
      type="button"
      disabled={activation === "checking" || (!connect && disabled)}
      aria-busy={activation === "checking"}
      onClick={connect ? () => setVisible(true) : onEarn}
      className={cn(ACTION, "bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50")}
    >
      {connect ? (
        "Connect wallet"
      ) : (
        <span>
          Earn<span className="sr-only"> with {symbol}</span>
        </span>
      )}
    </button>
  );
}
