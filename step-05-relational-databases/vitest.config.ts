import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/** Reads KEY=value lines from a git-ignored env file. */
function envFile(path: string): Record<string, string> {
  try {
    return Object.fromEntries(
      readFileSync(path, "utf8")
        .split(/\r?\n/)
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
  } catch {
    return {};
  }
}

// The tests use a REAL Neon database: the step-05-dev branch, never the live
// step-05 one. The Worker connects as the read-only app_reader role (from
// .dev.vars, as in `wrangler dev`); the tests seed and clean up their own
// companies with the owner role (from .env). See NOTES.md, "How to run".
const { DATABASE_URL } = envFile("./.dev.vars");
const { DATABASE_OWNER_URL } = envFile("./.env");
if (!DATABASE_URL || !DATABASE_OWNER_URL) {
  throw new Error("Tests need a Neon dev branch: run `npm run db:migrate` and `npm run db:app-url` first (see NOTES.md).");
}

// Runs the tests inside the real Workers runtime (workerd), using wrangler.jsonc,
// with a real (local) D1 database that gets the same migrations as production.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            // Tests call the Worker as http://localhost.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789",
            TEST_MIGRATIONS: migrations,
            DATABASE_URL,
            TEST_DATABASE_OWNER_URL: DATABASE_OWNER_URL,
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
  };
});
