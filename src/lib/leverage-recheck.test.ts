import { describe, expect, it } from "vitest";
import marketsJson from "./__fixtures__/phoenix-markets.json";
import { leverageAllowed, leverageRecheck, type PhoenixMarket } from "./hedge";

// The refusals /api/hedge and /api/hedge/simulate answer with, on Phoenix's recorded tiers.
const market = (symbol: string, markPriceUsd: number): PhoenixMarket => {
  const m = marketsJson.find((x) => x.symbol === symbol)!;
  return { markPriceUsd, lotDecimals: m.baseLotsDecimals, leverageTiers: m.leverageTiers, maintenanceBps: m.riskFactors.maintenanceBps };
};

describe("leverage refusals", () => {
  it("names the market's cap when asked for more", () => {
    expect(leverageAllowed({ symbol: "METADAO", leverage: 4, notionalUsd: 100, market: market("METADAO", 1), margin: "usdc" })).toEqual({
      ok: false,
      kind: "leverage",
      message: "Phoenix allows up to 3× on METADAO at this size.",
    });
    expect(leverageAllowed({ symbol: "SOL", leverage: 5, notionalUsd: 100, market: market("SOL", 60), margin: "usdc" })).toEqual({ maxLeverage: 5 });
  });

  it("caps an efficient hedge at its token's 1 ÷ (1 − discount)", () => {
    const allowed = leverageAllowed({ symbol: "ETH", leverage: 4 / 3, notionalUsd: 100, market: market("ETH", 3000), margin: { discountBps: 2500, exchangeRate: 1 } });
    expect(allowed).toEqual({ maxLeverage: expect.closeTo(4 / 3, 12) });
    expect(leverageAllowed({ symbol: "ETH", leverage: 1.4, notionalUsd: 100, market: market("ETH", 3000), margin: { discountBps: 2500, exchangeRate: 1 } })).toMatchObject({
      kind: "leverage",
      message: expect.stringContaining("Higher leverage only works on the Standard hedge"),
    });
  });

  it("refuses at simulate time once the live limit dropped below the quote", () => {
    const quoted = { symbol: "SOL", amountUsd: 100, leverage: 5, margin: "usdc" as const };
    expect(leverageRecheck({ ...quoted, market: market("SOL", 60) })).toBeNull();
    const lowered = { ...market("SOL", 60), leverageTiers: [{ maxLeverage: 3, maxSizeBaseLots: 1_000_000_000 }] };
    expect(leverageRecheck({ ...quoted, market: lowered })).toEqual({
      ok: false,
      expired: false,
      kind: "leverageChanged",
      message: "Phoenix lowered its limit since this quote. Phoenix allows up to 3× on SOL at this size. Choose a lower leverage.",
    });
  });
});
