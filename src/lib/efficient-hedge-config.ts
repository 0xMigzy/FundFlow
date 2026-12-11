// The efficient hedge (the spot bought is Phoenix margin for the short) is
// behind a flag until a real mainnet test passes: NEXT_PUBLIC_EFFICIENT_HEDGE=1
// shows it and lets /api/hedge build it. Margin tokens are switched on one at
// a time, each after its own test, with the same transaction shape.

export const EFFICIENT_HEDGE_ENABLED = process.env.NEXT_PUBLIC_EFFICIENT_HEDGE === "1";

/** Margin tokens an efficient hedge may use, in rollout order: JitoSOL first; hSOL, cbBTC, wETH and wHYPE after their tests. */
export const EFFICIENT_MARGIN_TOKENS: readonly string[] = ["JitoSOL"];

/** FundFlow can build an efficient hedge with this margin token now: the flag is on and the token is switched on. */
export function isMarginBuildable(token: string): boolean {
  return EFFICIENT_HEDGE_ENABLED && EFFICIENT_MARGIN_TOKENS.includes(token);
}

/** "usdc" for a standard hedge, else the margin token's symbol. */
export type HedgeMargin = "usdc" | string;
