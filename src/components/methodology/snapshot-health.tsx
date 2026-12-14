import { cacheLife } from "next/cache";
import { connection } from "next/server";

import { getDb } from "@/lib/db";
import { formatDateTime, formatInteger } from "@/lib/math";
import { snapshotHealth, type SnapshotHealth } from "@/lib/snapshot-store";

async function loadHealth(): Promise<SnapshotHealth | null> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  const db = getDb();
  if (!db) return null;
  try {
    return await snapshotHealth(db, Math.floor(Date.now() / 1000));
  } catch (error) {
    // The table only exists once the cron has run.
    if (error instanceof Error && error.message.includes("no such table")) return { lastTakenAt: null, hoursLast24h: 0 };
    throw error;
  }
}

/** "Last funding snapshot: 10 Dec 2026, 11:00 UTC · 14 of the last 24 hours recorded." */
export async function SnapshotHealthLine() {
  await connection();
  const health = await loadHealth();
  return (
    <p role="status" className="mb-4 text-sm text-muted-foreground">
      <b className="font-semibold text-foreground">Snapshot health.</b>{" "}
      {health === null || health.lastTakenAt === null ? (
        "No funding snapshot stored yet."
      ) : (
        <>
          Last funding snapshot: {formatDateTime(health.lastTakenAt, "UTC")} UTC · {formatInteger(health.hoursLast24h)} of the last 24
          hours recorded.
        </>
      )}{" "}
      Snapshots run hourly from an external cron, with GitHub Actions as a backup. Missed hours stay as gaps.
    </p>
  );
}
