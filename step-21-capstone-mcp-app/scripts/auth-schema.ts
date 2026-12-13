/**
 * Used ONLY by the Better Auth CLI to generate the D1 schema:
 *
 *   npm run auth:schema
 *
 * The CLI runs in Node, where there is no D1 binding, so this builds the
 * exact same Better Auth config as the Worker (createAuth) against an empty
 * in-memory SQLite database. D1 is SQLite, so the generated SQL fits it.
 * The output goes into migrations/ and is applied with `cf d1 migrations apply`.
 */
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth";

const env = {
  BETTER_AUTH_URL: "https://example.workers.dev",
  BETTER_AUTH_SECRET: "schema-generation-only-not-a-real-secret-0000",
  // Not a D1Database, but Better Auth accepts a node:sqlite database too.
  DB: new DatabaseSync(":memory:") as unknown as D1Database,
} as unknown as Env;

export const auth = createAuth(env);
