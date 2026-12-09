import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSpotQuotes, migrateSpotQuotes, quoteQueue, saveSpotQuote, SPOT_QUOTE_MAX_AGE_SECONDS } from "./spot-quotes";

const NOW = 1796763600;
const stored = (quotedAt: number, mint: string | null) => ({ quotedAt, mint });

describe("quoteQueue", () => {
  it("quotes never-quoted assets first, then the stalest, up to the limit", () => {
    const queue = quoteQueue(
      [
        { assetKey: "coin:jup", mint: "JUP" },
        { assetKey: "coin:sol", mint: "SOL" },
        { assetKey: "coin:bonk", mint: "BONK" },
        { assetKey: "rwa:nvidia", mint: "NVDAX" },
      ],
      {
        "coin:sol": stored(NOW - 7200, "SOL"),
        "coin:jup": stored(NOW - SPOT_QUOTE_MAX_AGE_SECONDS - 1, "JUP"),
        "rwa:nvidia": stored(NOW - 60, "NVDAX"),
      },
      NOW,
      2
    );
    expect(queue).toEqual(["coin:bonk", "coin:jup"]);
  });

  it("requotes at once when the coin's Solana mint changed since the last quote", () => {
    const queue = quoteQueue(
      [
        { assetKey: "coin:sol", mint: "SOL" },
        { assetKey: "coin:jup", mint: "JUP-NEW" },
      ],
      { "coin:sol": stored(NOW - 7200, "SOL"), "coin:jup": stored(NOW - 60, "JUP-OLD") },
      NOW,
      1
    );
    expect(queue).toEqual(["coin:jup"]);
  });

  it("requotes fresh-enough assets only when there is room, oldest first", () => {
    expect(
      quoteQueue(
        [
          { assetKey: "coin:sol", mint: "SOL" },
          { assetKey: "coin:jup", mint: "JUP" },
        ],
        { "coin:sol": stored(NOW - 7200, "SOL"), "coin:jup": stored(NOW - 60, "JUP") },
        NOW,
        5
      )
    ).toEqual(["coin:sol", "coin:jup"]);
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

  const save = (assetKey: string, returnedUsd: number, quotedAt: number, extra: Partial<Parameters<typeof saveSpotQuote>[1]> = {}) =>
    saveSpotQuote(db, {
      assetKey,
      mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      amountUsd: 1000,
      returnedUsd,
      spotPriceUsd: 0.2005,
      perpPriceUsd: 0.2002,
      verified: true,
      quotedAt,
      ...extra,
    });

  it("stores the round trip as a cost in bps, with the mint, both prices and Jupiter's verification", async () => {
    // $1,000 in, $998.15 back: $1.85 = 18.5 bps.
    await save("coin:jup", 998.15, NOW);
    const q = (await loadSpotQuotes(db))["coin:jup"];
    expect(q.costBps).toBeCloseTo(18.5, 9);
    expect(q).toMatchObject({
      quotedAt: NOW,
      mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      spotPriceUsd: 0.2005,
      perpPriceUsd: 0.2002,
      verified: true,
    });
  });

  it("keeps only the latest quote per asset", async () => {
    await save("coin:sol", 990, NOW - 3600);
    await save("coin:sol", 999, NOW, { verified: false });
    const quotes = await loadSpotQuotes(db);
    expect(Object.keys(quotes)).toEqual(["coin:sol"]);
    expect(quotes["coin:sol"].costBps).toBeCloseTo(10, 9);
    expect(quotes["coin:sol"].verified).toBe(false);
  });

  it("upgrades a table from before mints were stored; its rows count as unverified", async () => {
    const old = createClient({ url: ":memory:" });
    await old.execute(
      "CREATE TABLE spot_quotes (asset_key TEXT PRIMARY KEY, amount_usd REAL NOT NULL, returned_usd REAL NOT NULL, quoted_at INTEGER NOT NULL)"
    );
    await old.execute({ sql: "INSERT INTO spot_quotes VALUES (?, ?, ?, ?)", args: ["coin:jup", 1000, 998, NOW] });
    await migrateSpotQuotes(old);
    await migrateSpotQuotes(old); // idempotent
    expect((await loadSpotQuotes(old))["coin:jup"]).toMatchObject({ mint: null, spotPriceUsd: null, verified: false });
    old.close();
  });
});
