import { describe, expect, it } from "vitest";

import {
  comparisonVenues,
  countSelected,
  deselectAll,
  groupState,
  matchVenues,
  selectAll,
  toggleGroup,
  toggleVenue,
  type PickerVenue,
} from "./venue-picker";

const venues: PickerVenue[] = [
  { id: "binance_futures", name: "Binance", kind: "cex" },
  { id: "okex_swap", name: "OKX", kind: "cex" },
  { id: "hyperliquid", name: "Hyperliquid", kind: "dex" },
  { id: "robinhood-chain-lighter-futures", name: "Lighter (Robinhood Chain)", kind: "dex" },
];
const all = venues.map((v) => v.id);

describe("comparison venues", () => {
  it("are the tracked venues that aren't supported", () => {
    const tracked = [
      { id: "phoenix", supported: true },
      { id: "binance_futures", supported: false },
      { id: "backpack-futures", supported: true },
      { id: "hyperliquid", supported: false },
    ];
    expect(comparisonVenues(tracked).map((v) => v.id)).toEqual(["binance_futures", "hyperliquid"]);
  });
});

describe("group checkbox", () => {
  it("is all, none or some with the venues in it, and overall without a group", () => {
    expect(groupState(venues, all, "cex")).toBe("all");
    expect(groupState(venues, ["binance_futures", "hyperliquid"], "cex")).toBe("some");
    expect(groupState(venues, ["hyperliquid"], "cex")).toBe("none");
    expect(groupState(venues, ["hyperliquid"])).toBe("some");
    expect(groupState(venues, [])).toBe("none");
    expect(groupState([], [], "dex")).toBe("none");
  });

  it("deselects a whole group in one click, and selects it all again from some or none", () => {
    const cleared = toggleGroup(venues, all, "cex");
    expect(cleared).toEqual(["hyperliquid", "robinhood-chain-lighter-futures"]);
    expect(groupState(venues, cleared, "cex")).toBe("none");
    expect(toggleGroup(venues, cleared, "cex")).toEqual(all);
    expect(toggleGroup(venues, ["okex_swap", "hyperliquid"], "dex")).toEqual(["okex_swap", "hyperliquid", "robinhood-chain-lighter-futures"]);
  });

  it("toggles every venue at once without a group", () => {
    expect(toggleGroup(venues, all)).toEqual([]);
    expect(toggleGroup(venues, ["okex_swap"])).toEqual(all);
  });
});

describe("venue checkbox", () => {
  it("selects and deselects one venue, keeping the venues' order", () => {
    const off = toggleVenue(venues, all, "okex_swap");
    expect(off).toEqual(["binance_futures", "hyperliquid", "robinhood-chain-lighter-futures"]);
    expect(toggleVenue(venues, off, "okex_swap")).toEqual(all);
  });

  it("can leave a group, or every venue, deselected", () => {
    expect(toggleVenue(venues, ["hyperliquid"], "hyperliquid")).toEqual([]);
  });

  it("keeps selected venues missing from this refresh", () => {
    expect(toggleVenue(venues, ["gone_venue", "okex_swap"], "hyperliquid")).toEqual(["okex_swap", "hyperliquid", "gone_venue"]);
    expect(deselectAll(venues, ["gone_venue", "okex_swap"])).toEqual(["gone_venue"]);
  });

  it("counts selected venues per group and overall, ignoring unknown ids", () => {
    const selected = ["okex_swap", "hyperliquid", "gone_venue"];
    expect(countSelected(venues, selected, "cex")).toEqual({ selected: 1, total: 2 });
    expect(countSelected(venues, selected, "dex")).toEqual({ selected: 1, total: 2 });
    expect(countSelected(venues, selected)).toEqual({ selected: 2, total: 4 });
  });
});

describe("select all and deselect all", () => {
  it("select or clear every venue", () => {
    expect(selectAll(venues, ["okex_swap"])).toEqual(all);
    expect(deselectAll(venues, all)).toEqual([]);
  });
});

describe("search", () => {
  it("finds venues across groups by name or id, ignoring case and punctuation", () => {
    expect(matchVenues(venues, "lighter robinhood").map((v) => v.id)).toEqual(["robinhood-chain-lighter-futures"]);
    expect(matchVenues(venues, "ROBINHOOD").map((v) => v.id)).toEqual(["robinhood-chain-lighter-futures"]);
    expect(matchVenues(venues, "okex").map((v) => v.id)).toEqual(["okex_swap"]);
    expect(matchVenues(venues, "  ")).toHaveLength(venues.length);
    expect(matchVenues(venues, "zzz")).toEqual([]);
  });
});
