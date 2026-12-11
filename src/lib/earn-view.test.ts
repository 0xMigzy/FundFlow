import { describe, expect, it } from "vitest";

import {
  breakEvenLabel,
  DEFAULT_SIZE_USD,
  EXAMPLE_HOLD_DAYS,
  freshnessBySource,
  freshnessOf,
  holdExample,
  parseSizeUsd,
  riskLabel,
  riskRank,
  rowEstimates,
  SIZE_PRESETS,
  sortRows,
  SOURCE_EXPECTED_MS,
  stableOrder,
  worstFreshness,
  type EarnSortKey,
} from "./earn-view";
import { rowReturn } from "./math";
import type { SpotRow } from "./scanner-model";

// Rows carry only what these helpers read; values chosen for hand-checkable sums.
type RowFields = Pick<
  SpotRow,
  "key" | "margin" | "kind" | "hourlyRate" | "apr" | "feesBps" | "stakingYield" | "capitalPerDollar" | "marginOption" | "breakEvenDays" | "grade"
> & { symbol: string };

function row(fields: Partial<RowFields> & { key: string }): SpotRow {
  const hourlyRate = fields.hourlyRate ?? 0.00006;
  return {
    margin: "USDC",
    kind: "standard",
    feesBps: 0,
    stakingYield: null,
    capitalPerDollar: 2,
    marginOption: null,
    breakEvenDays: 1,
    grade: "A",
    ...fields,
    hourlyRate,
    apr: hourlyRate * 8760,
    asset: { key: `coin:${fields.symbol ?? "sol"}`, kind: "coin", symbol: fields.symbol ?? "SOL", name: "", image: "" },
  } as unknown as SpotRow;
}

describe("parseSizeUsd", () => {
  it("reads plain and formatted dollars", () => {
    expect(parseSizeUsd("1000")).toEqual({ ok: true, value: 1000 });
    expect(parseSizeUsd(" $2,500.50 ")).toEqual({ ok: true, value: 2500.5 });
    expect(parseSizeUsd(".5")).toEqual({ ok: true, value: 0.5 });
    expect(parseSizeUsd("10,000,000")).toEqual({ ok: true, value: 10_000_000 });
  });

  it("explains empty, non-numeric, zero, negative and too-large sizes", () => {
    expect(parseSizeUsd("")).toEqual({ ok: false, message: "Enter a size in dollars." });
    expect(parseSizeUsd("   ")).toEqual({ ok: false, message: "Enter a size in dollars." });
    for (const text of ["abc", "1e3", "1.2.3", "12$", "Infinity"]) {
      expect(parseSizeUsd(text)).toEqual({ ok: false, message: "Enter a size in dollars, like 1,000." });
    }
    expect(parseSizeUsd("0")).toEqual({ ok: false, message: "Enter a size above $0." });
    expect(parseSizeUsd("0.00")).toEqual({ ok: false, message: "Enter a size above $0." });
    expect(parseSizeUsd("-5")).toEqual({ ok: false, message: "Enter a size above $0." });
    expect(parseSizeUsd("10000000.01")).toEqual({ ok: false, message: "The largest size per leg is $10,000,000." });
  });

  it("accepts every preset and the default", () => {
    for (const size of [...SIZE_PRESETS, DEFAULT_SIZE_USD]) expect(parseSizeUsd(String(size))).toEqual({ ok: true, value: size });
  });
});

describe("freshnessOf", () => {
  it("is live up to 60 s, delayed up to 5 min, then stale, for fast sources", () => {
    const expected = SOURCE_EXPECTED_MS.market;
    expect(expected).toBe(30_000);
    expect(freshnessOf(0, expected)).toBe("live");
    expect(freshnessOf(60_000, expected)).toBe("live");
    expect(freshnessOf(60_001, expected)).toBe("delayed");
    expect(freshnessOf(300_000, expected)).toBe("delayed");
    expect(freshnessOf(300_001, expected)).toBe("stale");
  });

  it("scales with a slow source's expected update: hourly quotes are live for an hour, delayed for 5", () => {
    const hour = SOURCE_EXPECTED_MS.quotes;
    expect(freshnessOf(hour, hour)).toBe("live");
    expect(freshnessOf(hour + 1, hour)).toBe("delayed");
    expect(freshnessOf(5 * hour, hour)).toBe("delayed");
    expect(freshnessOf(5 * hour + 1, hour)).toBe("stale");
  });

  it("judges each source against its own expected update, skipping sources without data", () => {
    const now = 1_800_000_000_000;
    const freshness = { market: now - 90_000, quotes: now - 2 * 3_600_000, history: null, staking: now - 60_000 };
    expect(freshnessBySource(freshness, now)).toEqual({ market: "delayed", quotes: "delayed", history: null, staking: "live" });
    expect(freshnessBySource({ ...freshness, market: now - 301_000 }, now).market).toBe("stale");
  });

  it("reports the worst of several, live when there are none", () => {
    expect(worstFreshness(["live", null, "delayed"])).toBe("delayed");
    expect(worstFreshness(["delayed", "stale", "live"])).toBe("stale");
    expect(worstFreshness([null])).toBe("live");
  });
});

describe("riskLabel", () => {
  it("names each grade, and no grade as limited data", () => {
    expect(riskLabel({ grade: "A" })).toBe("Low risk");
    expect(riskLabel({ grade: "B" })).toBe("Elevated risk");
    expect(riskLabel({ grade: "C" })).toBe("High risk");
    expect(riskLabel({ grade: null })).toBe("Limited data");
  });

  it("ranks less risky first, limited data last", () => {
    expect([riskRank({ grade: "A" }), riskRank({ grade: "B" }), riskRank({ grade: "C" }), riskRank({ grade: null })]).toEqual([0, 1, 2, 3]);
  });
});

describe("breakEvenLabel", () => {
  it("shows the days with one decimal", () => {
    expect(breakEvenLabel({ breakEvenDays: 2.986, hourlyRate: 0.0001, stakingYield: null })).toBe("3.0 days");
    expect(breakEvenLabel({ breakEvenDays: 0.4, hourlyRate: 0.0001, stakingYield: null })).toBe("0.4 days");
  });

  it("says funding doesn't pay back the fees when it earns nothing", () => {
    expect(breakEvenLabel({ breakEvenDays: null, hourlyRate: -0.00001, stakingYield: null })).toBe("Not at today's rate");
    expect(breakEvenLabel({ breakEvenDays: null, hourlyRate: 0, stakingYield: null })).toBe("Not at today's rate");
    // Staking that outweighs negative funding still earns.
    expect(breakEvenLabel({ breakEvenDays: null, hourlyRate: -0.000001, stakingYield: 0.06 })).toBe("—");
  });

  it("shows a dash without a figure", () => {
    expect(breakEvenLabel({ breakEvenDays: Number.NaN, hourlyRate: 0.0001, stakingYield: null })).toBe("—");
    expect(breakEvenLabel({ breakEvenDays: Infinity, hourlyRate: 0.0001, stakingYield: null })).toBe("—");
  });
});

describe("sortRows", () => {
  // a and b: same funding, b pays back 10% of fees (negative return). c and d: same return on capital.
  // a and d: same break-even and grade. c: no break-even figure, no grade.
  const a = row({ key: "k-a", symbol: "BTC", hourlyRate: 0.0001, breakEvenDays: 1, grade: "B" });
  const b = row({ key: "k-b", symbol: "sol", hourlyRate: 0.0001, feesBps: 1000, breakEvenDays: 4.2, grade: "A" });
  const c = row({ key: "k-c", symbol: "ETH", hourlyRate: 0.00005, breakEvenDays: null, grade: null });
  const d = row({ key: "k-d", symbol: "BTC", margin: "cbBTC", hourlyRate: 0.00005, breakEvenDays: 1, grade: "B" });
  const rows = [d, c, b, a];
  const order = (key: EarnSortKey, dir: "asc" | "desc") => sortRows(rows, key, dir, EXAMPLE_HOLD_DAYS).map((r) => r.key);

  it("sorts by return on capital at the hold, ties by row key either way", () => {
    expect(order("roc", "desc")).toEqual(["k-a", "k-c", "k-d", "k-b"]);
    expect(order("roc", "asc")).toEqual(["k-b", "k-c", "k-d", "k-a"]);
  });

  it("sorts by funding, ties by row key either way", () => {
    expect(order("funding", "desc")).toEqual(["k-a", "k-b", "k-c", "k-d"]);
    expect(order("funding", "asc")).toEqual(["k-c", "k-d", "k-a", "k-b"]);
  });

  it("sorts by break-even with no figure last either way", () => {
    expect(order("breakEven", "asc")).toEqual(["k-a", "k-d", "k-b", "k-c"]);
    expect(order("breakEven", "desc")).toEqual(["k-b", "k-a", "k-d", "k-c"]);
  });

  it("sorts by risk, low risk first ascending", () => {
    expect(order("risk", "asc")).toEqual(["k-b", "k-a", "k-d", "k-c"]);
    expect(order("risk", "desc")).toEqual(["k-c", "k-a", "k-d", "k-b"]);
  });

  it("sorts by asset and margin, ignoring case", () => {
    expect(order("asset", "asc")).toEqual(["k-d", "k-a", "k-c", "k-b"]);
    expect(order("asset", "desc")).toEqual(["k-b", "k-c", "k-a", "k-d"]);
  });

  it("ranks return on capital at the hold given: fees weigh less over 30 days", () => {
    // e: 0.004%/h less 40 bps of fees; f: 0.003%/h without fees. Over 7 days e nets 27 bps to f's 50; over 30, 248 to 216.
    const e = row({ key: "k-e", hourlyRate: 0.00004, feesBps: 40 });
    const f = row({ key: "k-f", hourlyRate: 0.00003 });
    expect(sortRows([e, f], "roc", "desc", 7).map((r) => r.key)).toEqual(["k-f", "k-e"]);
    expect(sortRows([e, f], "roc", "desc", 30).map((r) => r.key)).toEqual(["k-e", "k-f"]);
  });

  it("leaves its input alone", () => {
    sortRows(rows, "roc", "desc", EXAMPLE_HOLD_DAYS);
    expect(rows.map((r) => r.key)).toEqual(["k-d", "k-c", "k-b", "k-a"]);
  });
});

describe("stableOrder", () => {
  it("keeps shown rows in place with their new figures, appends new rows and drops gone ones", () => {
    const fresh = [row({ key: "k-a", hourlyRate: 0.0002 }), row({ key: "k-b" }), row({ key: "k-c" }), row({ key: "k-new" })];
    const ordered = stableOrder(["k-c", "k-gone", "k-a"], fresh);
    expect(ordered.map((r) => r.key)).toEqual(["k-c", "k-a", "k-b", "k-new"]);
    expect(ordered[1]).toBe(fresh[0]);
  });

  it("is the rows' own order with nothing shown yet", () => {
    const fresh = [row({ key: "k-b" }), row({ key: "k-a" })];
    expect(stableOrder([], fresh).map((r) => r.key)).toEqual(["k-b", "k-a"]);
  });
});

describe("rowEstimates", () => {
  // Standard: 0.006%/h is $1.44 a day per $1,000; 25.5 bps of fees; $2 of capital per $1.
  const standard = row({ key: "phoenix|JUP", hourlyRate: 0.00006, feesBps: 25.5 });
  // Efficient JitoSOL: 0.004%/h is $0.96 a day per $1,000; 17 bps of fees; 6% staking; 20% haircut.
  const jito = row({
    key: "phoenix|SOL:JitoSOL",
    margin: "JitoSOL",
    kind: "staked",
    hourlyRate: 0.00004,
    feesBps: 17,
    stakingYield: 0.06,
    capitalPerDollar: 1.2,
    marginOption: { discountBps: 2000 } as SpotRow["marginOption"],
  });

  it.each([100, 1_000, 10_000])("prices a $%i standard hedge over the 7-day example hold", (size) => {
    const k = size / 1000;
    const e = rowEstimates(standard, size, EXAMPLE_HOLD_DAYS);
    expect(e.spotUsd).toBe(size);
    expect(e.shortUsd).toBe(size);
    expect(e.capitalUsd).toBeCloseTo(2000 * k, 9);
    expect(e.fundingUsd).toBeCloseTo(10.08 * k, 9);
    expect(e.stakingUsd).toBe(0);
    expect(e.feesUsd).toBeCloseTo(2.55 * k, 9);
    expect(e.netUsd).toBeCloseTo(7.53 * k, 9);
    expect(e.returnOnCapital).toBeCloseTo((7.53 / 2000) * (365 / 7), 9);
    // The same yearly return as the row ranks by.
    expect(e.returnOnCapital).toBeCloseTo(rowReturn(standard, EXAMPLE_HOLD_DAYS).returnOnCapital!, 12);
  });

  it.each([100, 1_000, 10_000])("prices a $%i efficient JitoSOL hedge over the 7-day example hold, staking included", (size) => {
    const k = size / 1000;
    const staking = (1000 * 0.06 * 7) / 365;
    const e = rowEstimates(jito, size, EXAMPLE_HOLD_DAYS);
    expect(e.capitalUsd).toBeCloseTo(1200 * k, 9);
    expect(e.fundingUsd).toBeCloseTo(6.72 * k, 9);
    expect(e.stakingUsd).toBeCloseTo(staking * k, 9);
    expect(e.feesUsd).toBeCloseTo(1.7 * k, 9);
    expect(e.netUsd).toBeCloseTo((6.72 + staking - 1.7) * k, 9);
    expect(e.returnOnCapital).toBeCloseTo(((6.72 + staking - 1.7) / 1200) * (365 / 7), 9);
    expect(e.returnOnCapital).toBeCloseTo(rowReturn(jito, EXAMPLE_HOLD_DAYS).returnOnCapital!, 12);
  });

  it("ties up less capital with leverage: USDC margin of size ÷ leverage, or no top-up at the token's maximum", () => {
    expect(rowEstimates(standard, 1000, EXAMPLE_HOLD_DAYS, 2).capitalUsd).toBeCloseTo(1500, 9);
    expect(rowEstimates(jito, 1000, EXAMPLE_HOLD_DAYS, 1.25).capitalUsd).toBeCloseTo(1000, 9);
    expect(rowEstimates(standard, 1000, EXAMPLE_HOLD_DAYS, 2).returnOnCapital).toBeCloseTo(rowReturn(standard, EXAMPLE_HOLD_DAYS, 2).returnOnCapital!, 12);
  });

  it("shows a loss when fees outweigh the hold's funding", () => {
    const costly = row({ key: "phoenix|X", hourlyRate: 0.00001, feesBps: 50 });
    const e = rowEstimates(costly, 1000, EXAMPLE_HOLD_DAYS);
    // $1.68 of funding against $5 of fees.
    expect(e.netUsd).toBeCloseTo(1.68 - 5, 9);
    expect(e.returnOnCapital!).toBeLessThan(0);
  });
});

describe("holdExample", () => {
  it("reads as the example sentence: funding, fees, net and payback over the hold", () => {
    const standard = row({ key: "phoenix|JUP", hourlyRate: 0.00006, feesBps: 25.5 });
    const e = rowEstimates(standard, 1000, EXAMPLE_HOLD_DAYS);
    expect(holdExample({ holdDays: EXAMPLE_HOLD_DAYS, ...e, breakEvenDays: 2.55 / 1.44 })).toBe(
      "Hold 7 days: earn $10.08 funding · fees $2.55 · net +$7.53 · fees paid back in 1.8 days"
    );
  });

  it("shows a negative net honestly when the fees take longer than the hold", () => {
    // $1.68 of funding against $5 of fees: 20.8 days to pay back.
    const slow = rowEstimates(row({ key: "phoenix|X", hourlyRate: 0.00001, feesBps: 50 }), 1000, EXAMPLE_HOLD_DAYS);
    expect(holdExample({ holdDays: EXAMPLE_HOLD_DAYS, ...slow, breakEvenDays: 5 / 0.24 })).toBe(
      "Hold 7 days: earn $1.68 funding · fees $5 · net −$3.32 · fees paid back in 20.8 days"
    );
  });

  it("adds staking after funding, and says when the fees aren't paid back at today's rate", () => {
    expect(holdExample({ holdDays: 7, fundingUsd: 6.72, stakingUsd: 1.15, feesUsd: 1.7, netUsd: 6.17, breakEvenDays: 1.5 })).toBe(
      "Hold 7 days: earn $6.72 funding + $1.15 staking · fees $1.70 · net +$6.17 · fees paid back in 1.5 days"
    );
    expect(holdExample({ holdDays: 7, fundingUsd: 0, stakingUsd: 0, feesUsd: 2, netUsd: -2, breakEvenDays: null })).toBe(
      "Hold 7 days: earn $0 funding · fees $2 · net −$2 · fees not paid back at today's rate"
    );
  });

  it("keeps a small hedge's cents readable instead of rounding them to $0.00", () => {
    // $10 at 0.0015%/h: $0.0252 of funding over 7 days against $0.0284 of fees.
    expect(holdExample({ holdDays: 7, fundingUsd: 0.0252, stakingUsd: 0, feesUsd: 0.0284, netUsd: -0.0032, breakEvenDays: 7.9 })).toBe(
      "Hold 7 days: earn $0.025 funding · fees $0.028 · net −$0.0032 · fees paid back in 7.9 days"
    );
  });
});
