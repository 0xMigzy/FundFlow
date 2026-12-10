import { describe, expect, it } from "vitest";

import { assetKeyFor } from "./asset-match";

// Tickers as CoinGecko /derivatives returned them, 10 Dec 2026.
const backpackMeta = { symbol: "META.US_USDC_PERP", indexId: "META.US", coinId: null, rwaId: "meta-platforms" };
const krakenMeta = { symbol: "PF_METAXUSD", indexId: "METAX", coinId: null, rwaId: "meta-platforms" };
const phoenixMetaDao = { symbol: "METADAO", indexId: "METADAO", coinId: "meta-2-2", rwaId: null };

describe("assetKeyFor", () => {
  it("uses CoinGecko's rwa_id, else its coin_id", () => {
    expect(assetKeyFor(backpackMeta)).toBe("rwa:meta-platforms");
    expect(assetKeyFor({ coinId: "solana", rwaId: null })).toBe("coin:solana");
    // PAX Gold carries both ids: the RWA decides.
    expect(assetKeyFor({ coinId: "pax-gold", rwaId: "gold" })).toBe("rwa:gold");
  });

  it("matches Backpack's and Kraken's META only through the shared rwa_id", () => {
    expect(assetKeyFor(krakenMeta)).toBe(assetKeyFor(backpackMeta));
    // Without the id, Kraken's METAX is just a ticker: no asset, so no match.
    expect(assetKeyFor({ ...krakenMeta, rwaId: null })).toBeNull();
  });

  it("never matches on letters alone", () => {
    expect(assetKeyFor(phoenixMetaDao)).not.toBe(assetKeyFor(backpackMeta));
    expect(assetKeyFor({ coinId: null, rwaId: null })).toBeNull();
  });
});
