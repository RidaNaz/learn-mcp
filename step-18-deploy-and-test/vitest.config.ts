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

// The tests use a REAL Neon database: the step-18-dev branch, never the live
// step-18 one (both in the Neon project learn-mcp-2). The Worker's HYPERDRIVE binding connects as app_rw, exactly as
// in `wrangler dev`; the tests seed and clean up their own companies, and read
// the catalog, with the owner role. Both come from .env. See NOTES.md.
// The dedicated (enterprise) tier has its own dev branch, in its own Neon
// project, with its own owner URL and local Hyperdrive string.
// Step 17: CI writes its own .env (owner URLs of the step-18-ci branches from
// GitHub secrets, then `npm run db:app-url`), so this file is the only source.
const vars = envFile("./.env");
const {
  DATABASE_OWNER_URL,
  DATABASE_OWNER_URL_ENTERPRISE,
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: APP_URL,
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE: APP_URL_ENTERPRISE,
} = vars;
if (!APP_URL || !DATABASE_OWNER_URL || !APP_URL_ENTERPRISE || !DATABASE_OWNER_URL_ENTERPRISE) {
  throw new Error(
    "Tests need both Neon dev databases: run `npm run db:migrate`, `npm run db:app-url` and `npm run db:app-url -- --database HYPERDRIVE_ENTERPRISE` first (see NOTES.md).",
  );
}

// Wrangler's local Hyperdrive reads these variables, as `wrangler dev` does.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = APP_URL;
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = APP_URL_ENTERPRISE;

// Runs the tests inside the real Workers runtime (workerd), using wrangler.jsonc,
// with a real (local) D1 database that gets the same migrations as production.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // No remote bindings: the AI binding is never called in tests (they
        // use the test embedder below), so tests need no network for it and
        // no Cloudflare login, in CI too.
        remoteBindings: false,
        miniflare: {
          bindings: {
            // The deterministic test embedder instead of bge-m3 (src/embed.ts).
            EMBEDDINGS: "test",
            // Tests call the Worker as http://localhost.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789",
            // Step 16: a test-only confirmation key (the real one is a Wrangler secret).
            CONFIRM_STATE_KEY: "test-only-confirm-key-0123456789abcdef0123456789",
            TEST_MIGRATIONS: migrations,
            TEST_DATABASE_OWNER_URL: DATABASE_OWNER_URL,
            TEST_DATABASE_OWNER_URL_ENTERPRISE: DATABASE_OWNER_URL_ENTERPRISE,
          },
        },
      }),
    ],
    // pg is CommonJS with relative require()s; bundle it for the Workers runtime
    // (Cloudflare known issue "module resolution"). Wrangler does this on deploy.
    test: { deps: { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { external: [...builtinModules, /^node:/, "pg-native"] } } } }, setupFiles: ["./test/apply-migrations.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
  };
});
