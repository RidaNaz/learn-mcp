import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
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

// The tests use a REAL Neon database: the step-06-dev branch, never the live
// step-06 one. The Worker's HYPERDRIVE binding connects as app_rw, exactly as
// in `wrangler dev`; the tests seed and clean up their own companies, and read
// the catalog, with the owner role. Both come from .env. See NOTES.md.
const { DATABASE_OWNER_URL, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: APP_URL } = envFile("./.env");
if (!APP_URL || !DATABASE_OWNER_URL) {
  throw new Error("Tests need a Neon dev branch: run `npm run db:migrate` and `npm run db:app-url` first (see NOTES.md).");
}

// Wrangler's local Hyperdrive reads this variable, as `wrangler dev` does.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = APP_URL;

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
            TEST_DATABASE_OWNER_URL: DATABASE_OWNER_URL,
          },
        },
      }),
    ],
    // pg is CommonJS with relative require()s; bundle it for the Workers runtime
    // (Cloudflare known issue "module resolution"). Wrangler does this on deploy.
    test: { deps: { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { external: [...builtinModules, /^node:/, "pg-native"] } } } }, setupFiles: ["./test/apply-migrations.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
  };
});
