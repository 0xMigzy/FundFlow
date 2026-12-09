import { describe, expect, it } from "vitest";

import {
  canTurnOff,
  countOn,
  matchVenues,
  readPickerMemory,
  sectionState,
  toggleSection,
  toggleVenue,
  type PickerVenue,
} from "./venue-picker";

const venues: PickerVenue[] = [
  { id: "phoenix", name: "Phoenix", section: "solana" },
  { id: "pacifica", name: "Pacifica", section: "solana" },
  { id: "bulk", name: "BULK", section: "solana" },
  { id: "backpack-futures", name: "Backpack", section: "solana" },
  { id: "binance_futures", name: "Binance", section: "cex" },
  { id: "okex_swap", name: "OKX", section: "cex" },
  { id: "hyperliquid", name: "Hyperliquid", section: "dex" },
  { id: "robinhood-chain-lighter-futures", name: "Lighter (Robinhood Chain)", section: "dex" },
];
const none = new Set<string>();

describe("section checkbox", () => {
  it("is checked, unchecked or mixed with the venues in it", () => {
    expect(sectionState(venues, "cex", none)).toBe("all");
    expect(sectionState(venues, "cex", new Set(["okex_swap"]))).toBe("mixed");
    expect(sectionState(venues, "cex", new Set(["okex_swap", "binance_futures"]))).toBe("none");
  });

  it("unticks a whole section in one click, and ticks it all again from mixed or empty", () => {
    const cleared = toggleSection(venues, "cex", none);
    expect([...cleared].sort()).toEqual(["binance_futures", "okex_swap"]);
    expect(sectionState(venues, "cex", cleared)).toBe("none");
    expect(toggleSection(venues, "cex", cleared)).toEqual(none);
    expect(toggleSection(venues, "dex", new Set(["hyperliquid", "binance_futures"]))).toEqual(new Set(["binance_futures"]));
  });

  it("never unticks the whole Solana section", () => {
    expect(toggleSection(venues, "solana", none)).toEqual(none);
    // From mixed it ticks every Solana venue.
    expect(toggleSection(venues, "solana", new Set(["bulk", "pacifica"]))).toEqual(none);
  });
});

describe("venue checkbox", () => {
  it("ticks and unticks one venue", () => {
    const off = toggleVenue(venues, "binance_futures", none);
    expect(off).toEqual(new Set(["binance_futures"]));
    expect(toggleVenue(venues, "binance_futures", off)).toEqual(none);
  });

  it("keeps the last Solana venue ticked", () => {
    const threeOff = new Set(["phoenix", "pacifica", "bulk"]);
    expect(canTurnOff(venues, "backpack-futures", threeOff)).toBe(false);
    expect(toggleVenue(venues, "backpack-futures", threeOff)).toEqual(threeOff);
    expect(canTurnOff(venues, "bulk", new Set(["phoenix", "pacifica"]))).toBe(true);
    // Other sections can be emptied.
    expect(toggleVenue(venues, "hyperliquid", new Set(["robinhood-chain-lighter-futures"]))).toEqual(
      new Set(["robinhood-chain-lighter-futures", "hyperliquid"])
    );
  });

  it("counts ticked venues per section and overall", () => {
    const off = new Set(["okex_swap", "bulk"]);
    expect(countOn(venues, off, "solana")).toEqual({ on: 3, total: 4 });
    expect(countOn(venues, off)).toEqual({ on: 6, total: 8 });
  });
});

describe("search", () => {
  it("finds venues across sections by name, ignoring case and punctuation", () => {
    expect(matchVenues(venues, "lighter robinhood").map((v) => v.id)).toEqual(["robinhood-chain-lighter-futures"]);
    expect(matchVenues(venues, "robinhood").map((v) => v.id)).toEqual(["robinhood-chain-lighter-futures"]);
    expect(matchVenues(venues, "ph").map((v) => v.id)).toEqual(["phoenix"]);
    expect(matchVenues(venues, "  ")).toHaveLength(venues.length);
  });
});

describe("saved choices", () => {
  it("restores ticked venues and closed sections", () => {
    const raw = JSON.stringify({ off: ["okex_swap", "bulk"], collapsed: ["dex"] });
    expect(readPickerMemory(raw, venues)).toEqual({ off: ["okex_swap", "bulk"], collapsed: ["dex"] });
  });

  it("drops unknown venues and sections, and never restores every Solana venue off", () => {
    const raw = JSON.stringify({ off: ["gmx", "phoenix", "pacifica", "bulk", "backpack-futures", "okex_swap"], collapsed: ["spot", "cex"] });
    expect(readPickerMemory(raw, venues)).toEqual({ off: ["okex_swap"], collapsed: ["cex"] });
  });

  it("falls back to everything on for missing or broken data", () => {
    expect(readPickerMemory(null, venues)).toEqual({ off: [], collapsed: [] });
    expect(readPickerMemory("{not json", venues)).toEqual({ off: [], collapsed: [] });
    expect(readPickerMemory("[1,2]", venues)).toEqual({ off: [], collapsed: [] });
  });
});
