import "server-only";

import { createClient, type Client } from "@libsql/client";

let client: Client | null | undefined;

/** Turso client, or null when TURSO_DATABASE_URL is not configured. */
export function getDb(): Client | null {
  if (client === undefined) {
    const url = process.env.TURSO_DATABASE_URL;
    client = url ? createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN }) : null;
  }
  return client;
}
