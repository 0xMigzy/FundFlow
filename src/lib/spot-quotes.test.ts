import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSpotQuotes, migrateSpotQuotes, quoteQueue, saveSpotQuote, SPOT_QUOTE_MAX_AGE_SECONDS } from "./spot-quotes";

const NOW = 1796763600;

describe("quoteQueue", () => {
  it("quotes never-quoted assets first, then the stalest, up to the limit", () => {
    const queue = quoteQueue(
      ["coin:jup", "coin:sol", "coin:bonk", "rwa:nvidia"],
      { "coin:sol": NOW - 7200, "coin:jup": NOW - SPOT_QUOTE_MAX_AGE_SECONDS - 1, "rwa:nvidia": NOW - 60 },
      NOW,
      2
    );
    expect(queue).toEqual(["coin:bonk", "coin:jup"]);
  });

  it("requotes fresh-enough assets only when there is room, oldest first", () => {
    expect(quoteQueue(["coin:sol", "coin:jup"], { "coin:sol": NOW - 7200, "coin:jup": NOW - 60 }, NOW, 5)).toEqual([
      "coin:sol",
      "coin:jup",
    ]);
  });

  it("is empty with nothing to quote", () => {
    expect(quoteQueue([], {}, NOW, 5)).toEqual([]);
  });
});

describe("spot quote store", () => {
  let db: Client;
  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await migrateSpotQuotes(db);
  });
  afterEach(() => db.close());

  it("stores the round trip as a cost in basis points with its time", async () => {
    // $1,000 in, $998.15 back: $1.85 = 18.5 bps.
    await saveSpotQuote(db, { assetKey: "coin:jup", amountUsd: 1000, returnedUsd: 998.15, quotedAt: NOW });
    const quotes = await loadSpotQuotes(db);
    expect(quotes["coin:jup"].quotedAt).toBe(NOW);
    expect(quotes["coin:jup"].costBps).toBeCloseTo(18.5, 9);
  });

  it("keeps only the latest quote per asset", async () => {
    await saveSpotQuote(db, { assetKey: "coin:sol", amountUsd: 1000, returnedUsd: 990, quotedAt: NOW - 3600 });
    await saveSpotQuote(db, { assetKey: "coin:sol", amountUsd: 1000, returnedUsd: 999, quotedAt: NOW });
    const quotes = await loadSpotQuotes(db);
    expect(Object.keys(quotes)).toEqual(["coin:sol"]);
    expect(quotes["coin:sol"].costBps).toBeCloseTo(10, 9);
  });
});
