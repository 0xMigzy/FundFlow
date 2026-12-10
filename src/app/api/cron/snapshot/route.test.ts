import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hourBucket, markHourCompleted } from "@/lib/snapshot-store";

let db: Client;
vi.mock("@/lib/db", () => ({ getDb: () => db }));
vi.mock("server-only", () => ({}));

const { GET } = await import("./route");

const call = () => GET(new Request("https://fundflow.test/api/cron/snapshot", { headers: { authorization: "Bearer test-secret" } }));

describe("GET /api/cron/snapshot", () => {
  beforeEach(() => {
    db = createClient({ url: ":memory:" });
    vi.stubEnv("CRON_SECRET", "test-secret");
  });
  afterEach(() => {
    db.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("skips an hour another scheduler already completed, without calling any API", async () => {
    const hour = hourBucket(Date.now());
    await markHourCompleted(db, hour, hour + 60);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ takenAt: hour, skipped: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a call without the cron secret", async () => {
    const res = await GET(new Request("https://fundflow.test/api/cron/snapshot"));
    expect(res.status).toBe(401);
  });
});
