// The "use cache" handler for FundFlow: entries shared by every serverless
// instance through Turso, with a per-instance in-memory layer in front.
//
// Why: on Vercel each request can land on a fresh instance, and Next's default
// handler keeps entries in that instance's memory only, so cached CoinGecko
// reads (about 97 calls behind one /api/scan) ran again on almost every
// request. Here an entry written by one instance serves all of them until its
// cacheLife `expire`; past `revalidate` it is served while one instance (a
// lease in Turso) builds the fresh one in the background.
//
// Keys are namespaced per deployment, so a deploy never serves an entry built
// by different code. Without TURSO_DATABASE_URL (CI builds, tests) it is an
// in-memory cache like Next's own. Any Turso error counts as a miss: the cache
// can slow a request down, never break it.
// Contract: node_modules/next/dist/docs/app/api-reference/config/next-config-js/cacheHandlers.md
import { createClient } from "@libsql/client";

const NAMESPACE = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "local";
/** In-memory layer per instance. */
const MAX_MEMORY_BYTES = 64 * 1024 * 1024;
/** Larger values stay in this instance's memory only. */
const MAX_REMOTE_BYTES = 8 * 1024 * 1024;
/** No entry is kept in Turso longer than this, whatever its cacheLife says. */
const MAX_KEEP_MS = 7 * 24 * 3600 * 1000;
/** How long one instance may take to rebuild a stale entry before another may try. */
const LEASE_MS = 60 * 1000;
/** How often an instance reads other instances' tag invalidations. */
const TAG_REFRESH_MS = 5 * 1000;

const url = process.env.TURSO_DATABASE_URL;
const db = url ? createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN }) : null;

let ready = null;
function migrate() {
  ready ??= db
    .batch(
      [
        `CREATE TABLE IF NOT EXISTS next_cache (
          key TEXT PRIMARY KEY,
          meta TEXT NOT NULL,
          value BLOB NOT NULL,
          expires_at INTEGER NOT NULL,
          lease_until INTEGER NOT NULL DEFAULT 0
        )`,
        "CREATE INDEX IF NOT EXISTS next_cache_expires ON next_cache (expires_at)",
        "CREATE TABLE IF NOT EXISTS next_cache_tags (tag TEXT PRIMARY KEY, stale INTEGER NOT NULL DEFAULT 0, expired INTEGER NOT NULL DEFAULT 0)",
      ],
      "write"
    )
    .catch((error) => {
      ready = null;
      throw error;
    });
  return ready;
}

const remoteKey = (cacheKey) => `${NAMESPACE}:${cacheKey}`;
const now = () => Date.now();
const keepUntil = (entry) => entry.timestamp + Math.min(Number.isFinite(entry.expire) ? entry.expire * 1000 : MAX_KEEP_MS, MAX_KEEP_MS);

function warn(what, error) {
  console.error(`Cache ${what} failed:`, error instanceof Error ? error.message : error);
}

// ---------------------------------------------------------------------------
// In-memory layer: Map order is the LRU order.

const memory = new Map();
let memoryBytes = 0;

function remember(cacheKey, stored) {
  forget(cacheKey);
  memory.set(cacheKey, stored);
  memoryBytes += stored.value.byteLength;
  for (const [key, old] of memory) {
    if (memoryBytes <= MAX_MEMORY_BYTES) break;
    memory.delete(key);
    memoryBytes -= old.value.byteLength;
  }
}

function forget(cacheKey) {
  const old = memory.get(cacheKey);
  if (!old) return;
  memory.delete(cacheKey);
  memoryBytes -= old.value.byteLength;
}

// ---------------------------------------------------------------------------
// Tags: invalidation times in ms, shared through next_cache_tags.

const tagTimes = new Map();
let tagsReadAt = 0;

function tagState(tags, timestamp) {
  let stale = false;
  for (const tag of tags) {
    const t = tagTimes.get(tag);
    if (!t) continue;
    if (t.expired && t.expired <= now() && t.expired > timestamp) return "expired";
    if (t.stale && t.stale > timestamp) stale = true;
  }
  return stale ? "stale" : "fresh";
}

// ---------------------------------------------------------------------------

const pendingSets = new Map();

function streamOf(bytes) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function readRemote(cacheKey) {
  await migrate();
  const { rows } = await db.execute({
    sql: "SELECT meta, value FROM next_cache WHERE key = ? AND expires_at > ?",
    args: [remoteKey(cacheKey), now()],
  });
  if (rows.length === 0) return undefined;
  const value = rows[0].value;
  return { entry: JSON.parse(String(rows[0].meta)), value: new Uint8Array(value instanceof ArrayBuffer ? value : value.buffer ?? value) };
}

/** True when this instance may rebuild the entry now: it takes the lease, or there is no Turso to share it through. */
async function takeLease(cacheKey) {
  if (!db) return true;
  try {
    const t = now();
    const result = await db.execute({
      sql: "UPDATE next_cache SET lease_until = ? WHERE key = ? AND lease_until < ?",
      args: [t + LEASE_MS, remoteKey(cacheKey), t],
    });
    return result.rowsAffected > 0;
  } catch (error) {
    warn("lease", error);
    return true;
  }
}

const tursoCacheHandler = {
  async get(cacheKey, softTags) {
    const pending = pendingSets.get(cacheKey);
    if (pending) await pending;
    let stored = memory.get(cacheKey);
    if (stored) {
      memory.delete(cacheKey);
      memory.set(cacheKey, stored);
    } else if (db) {
      try {
        stored = await readRemote(cacheKey);
      } catch (error) {
        warn("read", error);
        return undefined;
      }
      if (stored) remember(cacheKey, stored);
    }
    if (!stored) return undefined;
    const { entry } = stored;
    const age = now() - entry.timestamp;
    if (entry.expire < 0 || now() > keepUntil(entry)) return undefined;
    const tags = tagState([...entry.tags, ...(softTags ?? [])], entry.timestamp);
    if (tags === "expired") return undefined;
    let revalidate = entry.revalidate;
    if (tags === "stale") revalidate = -1;
    else if (age > entry.revalidate * 1000 && !(await takeLease(cacheKey))) {
      // Another instance is rebuilding it: keep serving this copy as fresh for a little longer.
      revalidate = Math.ceil(age / 1000) + LEASE_MS / 1000;
    }
    return { ...entry, revalidate, value: streamOf(stored.value) };
  },

  async set(cacheKey, pendingEntry) {
    let done = () => {};
    pendingSets.set(
      cacheKey,
      new Promise((resolve) => {
        done = resolve;
      })
    );
    try {
      const entry = await pendingEntry;
      // An `expire: 0` entry is dynamic: Next never serves it back, so storing it is wasted work.
      if (entry.expire === 0) return;
      const value = new Uint8Array(await new Response(entry.value).arrayBuffer());
      const meta = { tags: entry.tags, stale: entry.stale, timestamp: entry.timestamp, expire: entry.expire, revalidate: entry.revalidate };
      remember(cacheKey, { entry: meta, value });
      if (!db || value.byteLength > MAX_REMOTE_BYTES) return;
      await migrate();
      await db.execute({
        sql: `INSERT INTO next_cache (key, meta, value, expires_at, lease_until) VALUES (?, ?, ?, ?, 0)
              ON CONFLICT(key) DO UPDATE SET meta = excluded.meta, value = excluded.value, expires_at = excluded.expires_at, lease_until = 0`,
        args: [remoteKey(cacheKey), JSON.stringify(meta), value, keepUntil(meta)],
      });
      // Now and then, reclaim entries nobody can read any more (expired, or from an older deploy's namespace once expired).
      if (Math.random() < 0.02) await db.execute({ sql: "DELETE FROM next_cache WHERE expires_at < ?", args: [now()] });
    } catch (error) {
      // An entry that failed to render or store is dropped: the next request renders it again.
      warn("write", error);
    } finally {
      done();
      pendingSets.delete(cacheKey);
    }
  },

  async refreshTags() {
    if (!db || now() - tagsReadAt < TAG_REFRESH_MS) return;
    tagsReadAt = now();
    try {
      await migrate();
      const { rows } = await db.execute("SELECT tag, stale, expired FROM next_cache_tags");
      for (const r of rows) tagTimes.set(String(r.tag), { stale: Number(r.stale), expired: Number(r.expired) });
    } catch (error) {
      warn("tag refresh", error);
    }
  },

  async getExpiration(tags) {
    return Math.max(0, ...tags.map((tag) => tagTimes.get(tag)?.expired ?? 0));
  },

  async updateTags(tags, durations) {
    const t = now();
    for (const tag of tags) {
      const times = tagTimes.get(tag) ?? { stale: 0, expired: 0 };
      if (durations) {
        times.stale = t;
        if (durations.expire !== undefined) times.expired = t + durations.expire * 1000;
      } else {
        times.expired = t;
      }
      tagTimes.set(tag, times);
    }
    if (!db) return;
    try {
      await migrate();
      await db.batch(
        tags.map((tag) => {
          const times = tagTimes.get(tag);
          return {
            sql: "INSERT INTO next_cache_tags (tag, stale, expired) VALUES (?, ?, ?) ON CONFLICT(tag) DO UPDATE SET stale = excluded.stale, expired = excluded.expired",
            args: [tag, times.stale, times.expired],
          };
        }),
        "write"
      );
    } catch (error) {
      warn("tag update", error);
    }
  },
};

export default tursoCacheHandler;
