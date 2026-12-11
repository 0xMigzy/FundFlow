import { describe, expect, it } from "vitest";

import { initialNeedsFetch } from "./use-polled-data";

describe("initialNeedsFetch", () => {
  const now = 1_000_000_000;
  const interval = 60_000;

  it("fetches at once without a server payload", () => {
    expect(initialNeedsFetch(false, null, now, interval)).toBe(true);
  });

  it("waits a full interval when the server payload is recent", () => {
    expect(initialNeedsFetch(true, now - 59_000, now, interval)).toBe(false);
    expect(initialNeedsFetch(true, now - interval, now, interval)).toBe(false);
  });

  it("fetches at once when the server payload is older than an interval", () => {
    expect(initialNeedsFetch(true, now - interval - 1, now, interval)).toBe(true);
    expect(initialNeedsFetch(true, now - 12 * 60_000, now, interval)).toBe(true);
  });

  it("trusts a payload without a timestamp", () => {
    expect(initialNeedsFetch(true, null, now, interval)).toBe(false);
  });
});
