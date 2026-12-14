import { describe, expect, it } from "vitest";

import {
  breakEvenLabel,
  CASH_CARRY_MIN_APR,
  carryRows,
  DEFAULT_CARRY_FILTERS,
  earnReturn,
  EXAMPLE_HOLD_DAYS,
  featuredRow,
  payingRows,
  appliedCarryFilters,
  freshnessBySource,
  fundingAprOf,
  freshnessOf,
  fundingBasisLabel,
  holdExample,
  lastingLabel,
  netRocOf,
  riskLabel,
  riskRank,
  rowEstimates,
  sortRows,
  SOURCE_EXPECTED_MS,
  stableOrder,
  staleSince,
  worstFreshness,
  type EarnSortKey,
} from "./earn-view";
import { rowReturn } from "./math";
import type { SpotRow } from "./scanner-model";

// Rows carry only what these helpers read; values chosen for hand-checkable sums.
// The funding basis (avgHourlyRate) is the live rate unless a test sets it.
type RowFields = Pick<SpotRow, "key" | "hourlyRate" | "avgHourlyRate" | "apr" | "feesBps" | "capitalPerDollar" | "breakEvenDays" | "grade"> & {
  symbol: string;
};

function row(fields: Partial<RowFields> & { key: string }): SpotRow {
  const hourlyRate = fields.hourlyRate ?? 0.00006;
  const avgHourlyRate = fields.avgHourlyRate ?? hourlyRate;
  return {
    feesBps: 0,
    stakingYield: null,
    capitalPerDollar: 2,
    breakEvenDays: 1,
    grade: "A",
    ...fields,
    hourlyRate,
    avgHourlyRate,
    apr: hourlyRate * 8760,
    asset: { key: `coin:${fields.symbol ?? "sol"}`, kind: "coin", symbol: fields.symbol ?? "SOL", name: "", image: "" },
  } as unknown as SpotRow;
}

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
    const freshness = { market: now - 90_000, quotes: now - 2 * 3_600_000, history: null };
    expect(freshnessBySource(freshness, now)).toEqual({ market: "delayed", quotes: "delayed", history: null });
    expect(freshnessBySource({ ...freshness, market: now - 301_000 }, now).market).toBe("stale");
  });

  it("reports the worst of several, live when there are none", () => {
    expect(worstFreshness(["live", null, "delayed"])).toBe("delayed");
    expect(worstFreshness(["delayed", "stale", "live"])).toBe("stale");
    expect(worstFreshness([null])).toBe("live");
  });

  it("dates a delay from the oldest stale source, and has none while nothing is stale", () => {
    const now = 1_800_000_000_000;
    const quotesAt = now - 5 * 3_600_000 - 1;
    expect(staleSince({ market: now - 301_000, quotes: quotesAt, history: null }, now)).toBe(quotesAt);
    expect(staleSince({ market: now - 90_000, quotes: now - 3_600_000, history: null }, now)).toBeNull();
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
    expect(breakEvenLabel({ breakEvenDays: 2.986, avgHourlyRate: 0.0001 })).toBe("3.0 days");
    expect(breakEvenLabel({ breakEvenDays: 0.4, avgHourlyRate: 0.0001 })).toBe("0.4 days");
  });

  it("says funding doesn't pay back the fees when the funding basis earns nothing", () => {
    expect(breakEvenLabel({ breakEvenDays: null, avgHourlyRate: -0.00001 })).toBe("Not at this funding");
    expect(breakEvenLabel({ breakEvenDays: null, avgHourlyRate: 0 })).toBe("Not at this funding");
    // Funding that earns, without a payback figure.
    expect(breakEvenLabel({ breakEvenDays: null, avgHourlyRate: 0.000001 })).toBe("—");
  });

  it("shows a dash without a figure", () => {
    expect(breakEvenLabel({ breakEvenDays: Number.NaN, avgHourlyRate: 0.0001 })).toBe("—");
    expect(breakEvenLabel({ breakEvenDays: Infinity, avgHourlyRate: 0.0001 })).toBe("—");
  });
});

describe("earnReturn", () => {
  it("is rowReturn on the 7-day average, not the live rate", () => {
    // Live 0.01%/h, 7-day average 0.006%/h: only the average counts.
    const r = row({ key: "phoenix|JUP", hourlyRate: 0.0001, avgHourlyRate: 0.00006, feesBps: 25.5 });
    const basis = { hourlyRate: 0.00006, feesBps: 25.5, stakingYield: null, capitalPerDollar: 2 };
    for (const hold of [7, 30, 90]) {
      expect(earnReturn(r, hold)).toEqual(rowReturn(basis, hold));
      expect(earnReturn(r, hold, 3)).toEqual(rowReturn(basis, hold, 3));
    }
  });

  it("spreads the round trip over the hold: Net APR rises with longer holds", () => {
    // 0.006%/h is 52.56% a year; 25.5 bps over 7 days is 13.30% a year, over 30 days 3.10%, over 90 days 1.03%.
    const r = row({ key: "phoenix|JUP", hourlyRate: 0.00006, feesBps: 25.5 });
    expect(earnReturn(r, 7).netApr).toBeCloseTo(0.5256 - (0.00255 * 365) / 7, 12);
    expect(earnReturn(r, 30).netApr).toBeCloseTo(0.5256 - (0.00255 * 365) / 30, 12);
    expect(earnReturn(r, 90).netApr).toBeCloseTo(0.5256 - (0.00255 * 365) / 90, 12);
  });
});

describe("fundingBasisLabel", () => {
  it("names the history behind the funding basis", () => {
    expect(fundingBasisLabel({ avgDays: 7 })).toBe("7d");
    expect(fundingBasisLabel({ avgDays: 160 / 24 })).toBe("7d");
    expect(fundingBasisLabel({ avgDays: 4 })).toBe("4d");
    expect(fundingBasisLabel({ avgDays: 18 / 24 })).toBe("18h");
    expect(fundingBasisLabel({ avgDays: 1 / 24 })).toBe("1h");
  });

  it("says now when the yield fell back to the current rate", () => {
    expect(fundingBasisLabel({ avgDays: null })).toBe("now");
  });
});

describe("lastingLabel", () => {
  it("puts each verdict in words", () => {
    expect(lastingLabel("marketWide")).toBe("Market-wide");
    expect(lastingLabel("aboveMost")).toBe("Above most venues");
    expect(lastingLabel("unproven")).toBe("Unproven");
  });
});

describe("sortRows", () => {
  // a and b: same funding, b pays back 10% of fees (negative return). c and d: same return on capital.
  // a and d: same break-even and grade. c: no break-even figure, no grade.
  const a = row({ key: "k-a", symbol: "BTC", hourlyRate: 0.0001, breakEvenDays: 1, grade: "B" });
  const b = row({ key: "k-b", symbol: "sol", hourlyRate: 0.0001, feesBps: 1000, breakEvenDays: 4.2, grade: "A" });
  const c = row({ key: "k-c", symbol: "ETH", hourlyRate: 0.00005, breakEvenDays: null, grade: null });
  const d = row({ key: "k-d", symbol: "btc", hourlyRate: 0.00005, breakEvenDays: 1, grade: "B" });
  const rows = [d, c, b, a];
  const order = (key: EarnSortKey, dir: "asc" | "desc") => sortRows(rows, key, dir, EXAMPLE_HOLD_DAYS).map((r) => r.key);

  it("sorts by return on capital at the hold, ties by row key either way", () => {
    expect(order("roc", "desc")).toEqual(["k-a", "k-c", "k-d", "k-b"]);
    expect(order("roc", "asc")).toEqual(["k-b", "k-c", "k-d", "k-a"]);
  });

  it("sorts by break-even with no figure last either way", () => {
    expect(order("breakEven", "asc")).toEqual(["k-a", "k-d", "k-b", "k-c"]);
    expect(order("breakEven", "desc")).toEqual(["k-b", "k-a", "k-d", "k-c"]);
  });

  it("sorts by risk, low risk first ascending", () => {
    expect(order("risk", "asc")).toEqual(["k-b", "k-a", "k-d", "k-c"]);
    expect(order("risk", "desc")).toEqual(["k-c", "k-a", "k-d", "k-b"]);
  });

  it("sorts by asset, ignoring case, ties by row key either way", () => {
    expect(order("asset", "asc")).toEqual(["k-a", "k-d", "k-c", "k-b"]);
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
  // 0.006%/h is $1.44 a day per $1,000; 25.5 bps of fees; $2 of capital per $1.
  const standard = row({ key: "phoenix|JUP", hourlyRate: 0.00006, feesBps: 25.5 });

  it.each([100, 1_000, 10_000])("prices a $%i hedge over the 7-day example hold", (size) => {
    const k = size / 1000;
    const e = rowEstimates(standard, size, EXAMPLE_HOLD_DAYS);
    expect(e.spotUsd).toBe(size);
    expect(e.shortUsd).toBe(size);
    expect(e.capitalUsd).toBeCloseTo(2000 * k, 9);
    expect(e.fundingUsd).toBeCloseTo(10.08 * k, 9);
    expect(e.feesUsd).toBeCloseTo(2.55 * k, 9);
    expect(e.netUsd).toBeCloseTo(7.53 * k, 9);
    expect(e.returnOnCapital).toBeCloseTo((7.53 / 2000) * (365 / 7), 9);
    // The same yearly return as the row ranks by.
    expect(e.returnOnCapital).toBeCloseTo(earnReturn(standard, EXAMPLE_HOLD_DAYS).returnOnCapital!, 12);
  });

  it("ties up less capital with leverage: USDC margin of size ÷ leverage", () => {
    // Per $1,000: 1× $2,000 · 2× $1,500 · 3× $1,333.
    expect(rowEstimates(standard, 1000, EXAMPLE_HOLD_DAYS, 2).capitalUsd).toBeCloseTo(1500, 9);
    expect(rowEstimates(standard, 1000, EXAMPLE_HOLD_DAYS, 3).capitalUsd).toBeCloseTo(4000 / 3, 9);
    expect(rowEstimates(standard, 1000, EXAMPLE_HOLD_DAYS, 2).returnOnCapital).toBeCloseTo(earnReturn(standard, EXAMPLE_HOLD_DAYS, 2).returnOnCapital!, 12);
  });

  it("shows a loss when fees outweigh the hold's funding", () => {
    const costly = row({ key: "phoenix|X", hourlyRate: 0.00001, feesBps: 50 });
    const e = rowEstimates(costly, 1000, EXAMPLE_HOLD_DAYS);
    // $1.68 of funding against $5 of fees.
    expect(e.netUsd).toBeCloseTo(1.68 - 5, 9);
    expect(e.returnOnCapital!).toBeLessThan(0);
  });

  it("earns the 7-day average, not the live rate", () => {
    const swung = row({ key: "phoenix|JUP", hourlyRate: 0.0003, avgHourlyRate: 0.00006, feesBps: 25.5 });
    expect(rowEstimates(swung, 1000, EXAMPLE_HOLD_DAYS).fundingUsd).toBeCloseTo(10.08, 9);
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

  it("says when the fees aren't paid back at today's rate", () => {
    expect(holdExample({ holdDays: 7, fundingUsd: 0, feesUsd: 2, netUsd: -2, breakEvenDays: null })).toBe(
      "Hold 7 days: earn $0 funding · fees $2 · net −$2 · fees not paid back at today's rate"
    );
  });

  it("keeps a small hedge's cents readable instead of rounding them to $0.00", () => {
    // $10 at 0.0015%/h: $0.0252 of funding over 7 days against $0.0284 of fees.
    expect(holdExample({ holdDays: 7, fundingUsd: 0.0252, feesUsd: 0.0284, netUsd: -0.0032, breakEvenDays: 7.9 })).toBe(
      "Hold 7 days: earn $0.025 funding · fees $0.028 · net −$0.0032 · fees paid back in 7.9 days"
    );
  });
});

describe("Cash & carry rows", () => {
  // 0.000005/h is 4.38% APR, 0.00001/h 8.76%, 0.00003/h 26.28%: below, above and well above the 5% default.
  const carry = (fields: Partial<RowFields> & { key: string }, extra: Partial<SpotRow> = {}): SpotRow => ({ ...row(fields), flags: [], ...extra });
  const low = carry({ key: "k-low", symbol: "LOW", hourlyRate: 0.000005 });
  const mid = carry({ key: "k-mid", symbol: "MID", hourlyRate: 0.00001, grade: "B" });
  const high = carry({ key: "k-high", symbol: "HIGH", hourlyRate: 0.00003, grade: "B" });
  const safe = carry({ key: "k-safe", symbol: "SAFE", hourlyRate: 0.00001, grade: "A" });
  // Live rate far above the threshold, 7-day average below it: the average decides.
  const spike = carry({ key: "k-spike", symbol: "SPIKE", hourlyRate: 0.001, avgHourlyRate: 0.000004 });
  const thin = carry({ key: "k-thin", symbol: "THIN", hourlyRate: 0.00003, grade: "A" }, { flags: ["thinBook"] });
  const stock = carry({ key: "k-stock", symbol: "NVDA", hourlyRate: 0.00003, grade: "C" }, { asset: { key: "rwa:nvda", kind: "rwa", symbol: "NVDA", name: "Nvidia", image: "" } });
  const all = [low, mid, high, safe, spike, thin, stock];
  const keys = (rows: readonly SpotRow[]) => rows.map((r) => r.key);
  const recommended = { key: "recommended" as const, dir: "desc" as const };

  it("reads funding APR from the 7-day average, and net ROC after fees at the 7-day example", () => {
    expect(fundingAprOf(spike)).toBeCloseTo(0.03504, 10);
    const fees = carry({ key: "k-fees", hourlyRate: 0.00003, feesBps: 40 });
    expect(netRocOf(fees)).toBeCloseTo(earnReturn(fees, EXAMPLE_HOLD_DAYS).returnOnCapital!, 12);
    // A 26.28% funding APR is 13.14% a year on the $2 of capital per $1 hedged at 1×, before fees.
    expect(netRocOf(high)).toBeCloseTo(0.1314, 10);
    // At 2× the margin halves: $1.50 per $1 hedged.
    expect(netRocOf(high, 2)).toBeCloseTo(0.2628 / 1.5, 10);
  });

  it("lists only hedgeable markets at or above the 5% default minimum funding APR", () => {
    expect(CASH_CARRY_MIN_APR).toBe(0.05);
    expect(DEFAULT_CARRY_FILTERS.hedgeableOnly).toBe(true);
    expect(keys(carryRows(all, DEFAULT_CARRY_FILTERS, [], recommended)).sort()).toEqual(["k-high", "k-mid", "k-safe", "k-stock"]);
    expect(keys(carryRows(all, { ...DEFAULT_CARRY_FILTERS, hedgeableOnly: false }, [], recommended)).sort()).toEqual(["k-high", "k-mid", "k-safe", "k-stock", "k-thin"]);
  });

  it("follows a changed threshold both ways", () => {
    expect(keys(carryRows(all, { ...DEFAULT_CARRY_FILTERS, hedgeableOnly: false, minApr: 0.2 }, [], recommended)).sort()).toEqual(["k-high", "k-stock", "k-thin"]);
    expect(keys(carryRows(all, { ...DEFAULT_CARRY_FILTERS, hedgeableOnly: false, minApr: 0 }, [], recommended))).toHaveLength(all.length);
  });

  it("keeps Hedgeable only on while a market passes, and turns it off on its own when none does", () => {
    const thinHigh = { ...high, flags: ["thinBook" as const] };
    // A clean market passes: stays on, the thin one is hidden.
    expect(appliedCarryFilters([thin, high], DEFAULT_CARRY_FILTERS, [])).toEqual({ filters: DEFAULT_CARRY_FILTERS, autoOff: false });
    // None passes: off, and says so.
    const none = appliedCarryFilters([thin, thinHigh], DEFAULT_CARRY_FILTERS, []);
    expect(none).toEqual({ filters: { ...DEFAULT_CARRY_FILTERS, hedgeableOnly: false }, autoOff: true });
    expect(keys(carryRows([thin, thinHigh], none.filters, [], recommended)).sort()).toEqual(["k-high", "k-thin"]);
    // Judged on the markets the other filters keep: a clean market below the minimum doesn't keep it on.
    const cleanLow = carry({ key: "k-cleanlow", hourlyRate: 0.000001 });
    expect(appliedCarryFilters([thin, cleanLow], DEFAULT_CARRY_FILTERS, []).autoOff).toBe(true);
    // Nothing matches the other filters either: left on, the empty state explains.
    expect(appliedCarryFilters([thin], { ...DEFAULT_CARRY_FILTERS, query: "zzz" }, []).autoOff).toBe(false);
    // The user's own choice is kept, even when it lists nothing.
    const chosen = { ...DEFAULT_CARRY_FILTERS, hedgeableAuto: false };
    expect(appliedCarryFilters([thin, thinHigh], chosen, [])).toEqual({ filters: chosen, autoOff: false });
  });

  it("filters by search, category, watchlist and hedgeable-only", () => {
    const filters = { ...DEFAULT_CARRY_FILTERS, minApr: 0 };
    expect(keys(carryRows(all, { ...filters, query: "nvi" }, [], recommended))).toEqual(["k-stock"]);
    expect(keys(carryRows(all, { ...filters, category: "tradfi" }, [], recommended))).toEqual(["k-stock"]);
    expect(keys(carryRows(all, { ...filters, category: "crypto" }, [], recommended))).not.toContain("k-stock");
    expect(keys(carryRows(all, { ...filters, watchOnly: true }, ["coin:MID", "rwa:nvda"], recommended)).sort()).toEqual(["k-mid", "k-stock"]);
    expect(keys(carryRows(all, { ...filters, watchOnly: true }, [], recommended))).toEqual([]);
    expect(keys(carryRows(all, { ...filters, hedgeableOnly: true }, [], recommended))).not.toContain("k-thin");
  });

  it("recommends lower risk first, then the better net return on capital", () => {
    expect(keys(carryRows([mid, high, safe], DEFAULT_CARRY_FILTERS, [], recommended))).toEqual(["k-safe", "k-high", "k-mid"]);
    expect(keys(carryRows([mid, high, safe], DEFAULT_CARRY_FILTERS, [], { key: "apr", dir: "asc" }))).toEqual(["k-mid", "k-safe", "k-high"]);
  });

  it("features the lowest-risk market that nets above zero over 7 days, warnings or not", () => {
    expect(featuredRow([mid, high, safe])?.key).toBe("k-safe");
    // Like Scan's Earn button: a thin book, closed market or flipped funding shows in the risk line, it doesn't rule a market out.
    expect(featuredRow([thin, high])?.key).toBe("k-thin");
    const closed = { ...high, key: "k-closed", flags: ["marketClosed" as const] };
    expect(featuredRow([closed])?.key).toBe("k-closed");
    const flipped = { ...high, key: "k-flip", flags: ["fundingFlipped" as const] };
    expect(payingRows([flipped, closed]).map((r) => r.key).sort()).toEqual(["k-closed", "k-flip"]);
    // Fees the 7-day example can't pay back: not featured.
    const costly = carry({ key: "k-costly", hourlyRate: 0.00001, feesBps: 500 });
    expect(featuredRow([costly])).toBeNull();
  });

  it("has no minimum funding APR: a low rate that pays after fees can be featured", () => {
    const lowPaying = carry({ key: "k-lowpay", hourlyRate: 0.04 / 8760, feesBps: 1 });
    expect(fundingAprOf(lowPaying)).toBeLessThan(CASH_CARRY_MIN_APR);
    expect(featuredRow([lowPaying])?.key).toBe("k-lowpay");
    expect(payingRows([lowPaying, low, spike]).map((r) => r.key)).toContain("k-lowpay");
    expect(featuredRow([])).toBeNull();
  });
});
