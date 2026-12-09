import { describe, expect, it } from "vitest";
import activated from "./__fixtures__/hedge/phoenix-trader-state-activated.json";
import uninitialized from "./__fixtures__/hedge/phoenix-trader-state-uninitialized.json";
import { isTraderActivated } from "./phoenix";

// Phoenix GET /v1/trader/state/{authority}, recorded 9 Dec 2026 (trimmed to capabilities).
describe("isTraderActivated", () => {
  it("accepts a trader who can deposit and open positions with a market order", () => {
    expect(isTraderActivated(activated)).toBe(true);
  });

  it("refuses a wallet Phoenix has never registered", () => {
    expect(isTraderActivated(uninitialized)).toBe(false);
  });

  it("refuses a registered trader without the trading capabilities (not activated yet)", () => {
    const registered = structuredClone(activated);
    registered.snapshot.capabilities.capabilities.depositCollateral.immediate = false;
    registered.snapshot.capabilities.capabilities.riskIncreasingTrade.immediate = false;
    expect(isTraderActivated(registered)).toBe(false);
  });

  it("throws on a response it can't read, rather than guessing", () => {
    expect(() => isTraderActivated({ error: "nope" })).toThrow();
  });
});
