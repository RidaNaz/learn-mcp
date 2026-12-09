/**
 * Gives the server role app_rw (migration 0008) a fresh random password and
 * builds its connection string. The password is never shown.
 *
 *   npm run db:app-url
 *       dev branch: writes it into .env (git-ignored) as
 *       CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE, which is
 *       where `wrangler dev` and the tests look for the HYPERDRIVE binding's
 *       local database. (Locally, Wrangler connects straight to Neon.)
 *   npm run db:app-url:prod -- --create-hyperdrive
 *       live branch, first time: creates the Hyperdrive config
 *       learn-mcp-step-18 (query caching OFF) and prints only its id.
 *   npm run db:app-url:prod -- --hyperdrive <hyperdrive-id>
 *       live branch, later: ROTATES the password and updates that config.
 *   npm run db:app-url:staging -- --hyperdrive <hyperdrive-id> --write-env
 *       step 18 CI: rotates the STAGING branch's password, updates its
 *       Hyperdrive config AND writes the local variable into .env, so the
 *       cross-tenant suite can run against staging while the deployed staging
 *       Worker keeps working with the same new password.
 *   Add `--database HYPERDRIVE_ENTERPRISE` to any of these for a dedicated
 *   company's database (its own Hyperdrive config, learn-mcp-step-18-enterprise).
 *   Either way the URL never lands in a file or the terminal.
 */
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeTarget, ownerPool, ownerUrl, targetFromArgs } from "./db.ts";

// Which tenant database: --database <binding>, default the shared HYPERDRIVE.
const target = targetFromArgs();
const LOCAL_KEY = target.localVar;
const HYPERDRIVE_NAME = target.hyperdriveName;
const create = process.argv.includes("--create-hyperdrive");
const writeEnv = process.argv.includes("--write-env");
const idIndex = process.argv.indexOf("--hyperdrive");
const hyperdriveId = idIndex > 0 ? process.argv[idIndex + 1] : undefined;
if (idIndex > 0 && !/^[0-9a-f]{32}$/.test(hyperdriveId ?? "")) {
  throw new Error("Pass the Hyperdrive config id: npm run db:app-url:prod -- --hyperdrive <hyperdrive-id>");
}

// Hex only, so it is safe to place inside the SQL string below.
const password = randomBytes(24).toString("hex");

const pool = ownerPool(target);
try {
  await pool.query(`ALTER ROLE app_rw WITH LOGIN PASSWORD '${password}'`);
} finally {
  await pool.end();
}

const url = ownerUrl(target);
url.username = "app_rw";
url.password = password;

if (create || hyperdriveId) {
  // Hyperdrive takes the parts separately; the password goes in as an argument
  // and Wrangler's output (which echoes the config) is NOT shown, only the id.
  // Query caching is OFF: a cached answer is keyed by the SQL text and its
  // parameters, not by the transaction's app.tenant_id, so it could hand one
  // company another's rows (book lesson 19.9).
  // Step 16: Node runs Wrangler directly, with no shell: on Windows `npx` needs
  // one, and cmd.exe would read a password's & or % as shell syntax.
  const wrangler = join(import.meta.dirname, "..", "node_modules", "wrangler", "bin", "wrangler.js");
  const output = execFileSync(
    process.execPath,
    [
      wrangler, "hyperdrive", create ? "create" : "update", create ? HYPERDRIVE_NAME : hyperdriveId!,
      "--origin-host", url.hostname, "--origin-port", url.port || "5432",
      "--database", url.pathname.slice(1), "--origin-user", "app_rw", "--origin-password", password,
      "--caching-disabled", "true",
    ],
    { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" },
  );
  const id = create ? output.match(/[0-9a-f]{32}/)?.[0] : hyperdriveId;
  console.log(`${create ? "Created" : "Updated"} Hyperdrive ${HYPERDRIVE_NAME} (id ${id ?? "unknown: run `npx wrangler hyperdrive list`"}) for ${describeTarget(url)}, caching off`);
}
if (writeEnv || !(create || hyperdriveId)) {
  const file = join(import.meta.dirname, "..", ".env");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !l.startsWith(`${LOCAL_KEY}=`)) : [];
  while (lines.length && lines.at(-1) === "") lines.pop();
  lines.push(`${LOCAL_KEY}=${url.toString()}`, "");
  writeFileSync(file, lines.join("\n"));
  console.log(`Wrote ${LOCAL_KEY} for ${describeTarget(url)} into .env`);
}
