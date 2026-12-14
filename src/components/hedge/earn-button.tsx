"use client";

import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { cn } from "cn";

import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { PHOENIX_ACTIVATE_URL } from "@/lib/phoenix";

/** Earn builds its transactions with FundFlow's Phoenix lookup table (set up on /dev/lut). */
export const ONE_CLICK_READY = Boolean(process.env.NEXT_PUBLIC_PHOENIX_LUT);

/** The Earn ticket's full-width main button: 44px everywhere. */
const ACTION = "inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-lg px-4 font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * The ticket's action: Review hedge for a wallet Phoenix has activated (or hasn't answered for); a link to
 * Phoenix for one it hasn't activated; "Connect wallet to review" opens the wallet picker when none is connected.
 */
export function ReviewHedgeButton({
  symbol,
  activation,
  onReview,
  disabled = false,
}: {
  symbol: string;
  activation: Activation;
  onReview: () => void;
  /** The ticket's choices can't be reviewed yet (no valid size). */
  disabled?: boolean;
}) {
  const { setVisible } = useWalletModal();
  if (activation === "inactive") {
    return (
      <a href={PHOENIX_ACTIVATE_URL} target="_blank" rel="noopener noreferrer" className={cn(ACTION, "border border-input hover:bg-muted")}>
        Activate on Phoenix first
        <span className="sr-only"> to hedge {symbol} (opens in a new tab)</span>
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
      onClick={connect ? () => setVisible(true) : onReview}
      className={cn(ACTION, "bg-primary text-primary-foreground transition-colors duration-200 hover:bg-primary/90 disabled:opacity-50")}
    >
      {connect ? (
        "Connect wallet to review"
      ) : (
        <span>
          Review hedge<span className="sr-only"> on {symbol}</span>
        </span>
      )}
    </button>
  );
}
