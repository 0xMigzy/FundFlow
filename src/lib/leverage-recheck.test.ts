import { describe, expect, it } from "vitest";
import marketsJson from "./__fixtures__/phoenix-markets.json";
import { leverageAllowed, leverageRecheck, type PhoenixMarket } from "./hedge";

// The refusals the opening steps and /api/hedge/simulate answer with, on Phoenix's recorded tiers.
const market = (symbol: string, markPriceUsd: number): PhoenixMarket => {
  const m = marketsJson.find((x) => x.symbol === symbol)!;
  return { markPriceUsd, lotDecimals: m.baseLotsDecimals, takerFeeRate: m.takerFee, leverageTiers: m.leverageTiers, maintenanceBps: m.riskFactors.maintenanceBps };
};

describe("leverage refusals", () => {
  it("names the cap when asked for more: FundFlow's 3×, or the market's own when lower", () => {
    expect(leverageAllowed({ symbol: "SOL", leverage: 3, notionalUsd: 100, market: market("SOL", 60) })).toEqual({ maxLeverage: 3 });
    expect(leverageAllowed({ symbol: "SOL", leverage: 4, notionalUsd: 100, market: market("SOL", 60) })).toEqual({
      ok: false,
      kind: "leverage",
      message: "Phoenix allows up to 3× on SOL at this size.",
    });
    const twoX = { ...market("SOL", 60), leverageTiers: [{ maxLeverage: 2, maxSizeBaseLots: 1_000_000_000 }] };
    expect(leverageAllowed({ symbol: "SOL", leverage: 3, notionalUsd: 100, market: twoX })).toEqual({
      ok: false,
      kind: "leverage",
      message: "Phoenix allows up to 2× on SOL at this size.",
    });
  });

  it("refuses at simulate time once the live limit dropped below the quote", () => {
    const quoted = { symbol: "SOL", amountUsd: 100, leverage: 3 };
    expect(leverageRecheck({ ...quoted, market: market("SOL", 60) })).toBeNull();
    const lowered = { ...market("SOL", 60), leverageTiers: [{ maxLeverage: 2, maxSizeBaseLots: 1_000_000_000 }] };
    expect(leverageRecheck({ ...quoted, market: lowered })).toEqual({
      ok: false,
      expired: false,
      kind: "leverageChanged",
      message: "Phoenix lowered its limit since this quote. Phoenix allows up to 2× on SOL at this size. Choose a lower leverage.",
    });
  });
});
