// Phoenix facts the hedge flow needs, safe for the browser.
import { z } from "zod";

/** Where a wallet registers and gets activated for trading (Phoenix co-signs activation). */
export const PHOENIX_ACTIVATE_URL = "https://www.phoenix.trade";
export const PHOENIX_API_URL = "https://perp-api.phoenix.trade";

const capability = z.object({ immediate: z.boolean() });
const traderStateSchema = z.object({
  snapshot: z.object({
    capabilities: z.object({
      capabilities: z.object({
        placeMarketOrder: capability,
        riskIncreasingTrade: capability,
        depositCollateral: capability,
      }),
    }),
  }),
});

/**
 * Phoenix GET /v1/trader/state/{authority}: activated means the trader can
 * deposit and open a position with a market order right away, which is what
 * the one-click hedge does. Never-registered wallets come back with every
 * capability off; registered but not activated ones can't deposit.
 */
export function isTraderActivated(json: unknown): boolean {
  const { capabilities } = traderStateSchema.parse(json).snapshot.capabilities;
  return capabilities.placeMarketOrder.immediate && capabilities.riskIncreasingTrade.immediate && capabilities.depositCollateral.immediate;
}
