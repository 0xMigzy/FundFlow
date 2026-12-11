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
  it("shows no data where CoinGecko had none, and no peg line for a plain coin", () => {
    expect(states(hedgeCheckList(NONE, { tokenised: false }))).toEqual({
      lasting: "none",
      exit: "none",
      basis: "none",
    });
  });

  it("warns on a Phoenix-only rate and a basis against the short; checks a stock's peg", () => {
    expect(states(hedgeCheckList(ALL, { tokenised: true }))).toEqual({
      lasting: "warn",
      exit: "pass",
      basis: "warn",
      peg: "pass",
    });
  });

  it("checks a margin token's peg to its coin, flagging a wide gap", () => {
    const lines = hedgeCheckList({ ...NONE, peg: { gap: -0.008, flagged: true } }, { tokenised: false, margin: "hSOL" });
    expect(lines.find((l) => l.key === "peg")).toMatchObject({ label: "Margin peg", state: "warn", detail: "Peg gap −0.80% between hSOL and its coin." });
  });
});
