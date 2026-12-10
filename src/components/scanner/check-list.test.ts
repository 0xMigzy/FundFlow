import { describe, expect, it } from "vitest";

import { hedgeCheckList, type CheckLine } from "@/components/scanner/check-list";
import type { HedgeChecks } from "@/lib/hedge-checks";

const NONE: HedgeChecks = { lasting: null, exitLiquidity: null, basis: null, peg: null };
const ALL: HedgeChecks = {
  lasting: { verdict: "phoenixOnly", medianApr: 0.05, venues: 9 },
  exitLiquidity: { liquidityUsd: 3_000_000, share: 0.0003, thin: false },
  basis: { basis: -0.01, days: 9, flagged: true },
  peg: { gap: 0.002, flagged: false },
};
const states = (lines: CheckLine[]) => Object.fromEntries(lines.map((l) => [l.key, l.state]));

describe("hedgeCheckList", () => {
  it("shows no data where CoinGecko had none, and no peg line for a plain coin on USDC", () => {
    expect(states(hedgeCheckList(NONE, { margin: null, tokenised: false, amountUsd: 1000 }))).toEqual({
      lasting: "none",
      exit: "none",
      basis: "none",
    });
  });

  it("warns on a Phoenix-only rate and a basis against the short; checks a stock's peg", () => {
    expect(states(hedgeCheckList(ALL, { margin: null, tokenised: true, amountUsd: 1000 }))).toEqual({
      lasting: "warn",
      exit: "pass",
      basis: "warn",
      peg: "pass",
    });
  });

  it("with a margin token, judges exit liquidity and peg on the token, not the coin", () => {
    const margin = { margin: "JitoSOL", peg: { gap: -0.01, flagged: true }, exitLiquidityUsd: 100_000, exchangeRate: 1.27 };
    const lines = hedgeCheckList(ALL, { margin, tokenised: false, amountUsd: 1000 });
    expect(states(lines)).toEqual({ lasting: "warn", exit: "warn", basis: "warn", peg: "warn" });
    expect(lines.find((l) => l.key === "peg")?.label).toBe("JitoSOL peg");
    expect(lines.find((l) => l.key === "exit")?.detail).toMatch(/^Thin: .* of JitoSOL/);
  });

  it("passes a deep margin token and shows no data for one without figures", () => {
    const deep = { margin: "SOL", peg: { gap: 0, flagged: false }, exitLiquidityUsd: 50_000_000, exchangeRate: null };
    expect(states(hedgeCheckList(NONE, { margin: deep, tokenised: false, amountUsd: 1000 }))).toMatchObject({ exit: "pass", peg: "pass" });
    const bare = { ...deep, peg: null, exitLiquidityUsd: null };
    expect(states(hedgeCheckList(NONE, { margin: bare, tokenised: false, amountUsd: 1000 }))).toMatchObject({ exit: "none", peg: "none" });
  });
});
