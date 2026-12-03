/**
 * Shared bits for the database scripts (run with Node, never in the Worker).
 * They connect as the Neon OWNER role, from DATABASE_OWNER_URL, which the npm
 * scripts load from the git-ignored .env (dev branch) or .env.production
 * (the live step-06 branch).
 */
import { Pool } from "@neondatabase/serverless";

export function ownerUrl(): URL {
  const raw = process.env.DATABASE_OWNER_URL;
  if (!raw) {
    throw new Error("DATABASE_OWNER_URL is not set. Put the Neon owner connection string in .env (see .env.example).");
  }
  return new URL(raw);
}

/** A WebSocket connection pool: needed for multi-statement migration files and transactions. */
export function ownerPool(): Pool {
  return new Pool({ connectionString: ownerUrl().toString() });
}

/** Which database we're talking to, without the password. */
export function describeTarget(url: URL): string {
  return `${url.username}@${url.hostname.split(".")[0]}${url.pathname}`;
}
