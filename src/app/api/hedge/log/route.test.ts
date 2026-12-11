import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => null }));

import { POST } from "./route";

const post = (body: unknown) => POST(new Request("https://fundflow.test/api/hedge/log", { method: "POST", body: JSON.stringify(body) }));
const SIGNATURE = "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U";

describe("POST /api/hedge/log", () => {
  let info: Mock<(line: string) => void>;
  beforeEach(() => {
    info = vi.fn();
    vi.spyOn(console, "info").mockImplementation(info);
  });
  afterEach(() => vi.restoreAllMocks());

  it("writes one hedge.attempt line with the step and answers 204", async () => {
    const res = await post({ flow: "close", step: "closeSpot", event: "landed", quoteAgeMs: 12_400, signature: SIGNATURE, bytes: 1_061, accounts: 52 });
    expect(res.status).toBe(204);
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.parse(info.mock.calls[0][0])).toEqual({
      event: "hedge.attempt",
      attempt: "landed",
      flow: "close",
      step: "closeSpot",
      quoteAgeMs: 12_400,
      signature: SIGNATURE,
      bytes: 1_061,
      accounts: 52,
    });
  });

  it("shortens addresses in the error to first4…last4", async () => {
    const res = await post({ flow: "open", event: "sendFailed", error: "Account 7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97 not found" });
    expect(res.status).toBe(204);
    expect(JSON.parse(info.mock.calls[0][0]).error).toBe("Account 7PXm…JN97 not found");
  });

  it("refuses fields outside the contract, such as a wallet, without logging", async () => {
    const res = await post({ flow: "open", step: "openSpot", event: "signed", wallet: "7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97" });
    expect(res.status).toBe(400);
    expect(info).not.toHaveBeenCalled();
  });

  it("refuses unknown flows, steps and events, long errors and bad numbers", async () => {
    const bad = [
      { flow: "standard-open", event: "signed" },
      { flow: "open", step: "openBoth", event: "signed" },
      { flow: "open", event: "exploded" },
      { flow: "open", event: "reverted", error: "x".repeat(301) },
      { flow: "open", event: "sent", quoteAgeMs: -1 },
      { flow: "open", event: "sent", signature: "not a signature" },
      null,
    ];
    for (const body of bad) expect((await post(body)).status).toBe(400);
    expect(info).not.toHaveBeenCalled();
  });
});
