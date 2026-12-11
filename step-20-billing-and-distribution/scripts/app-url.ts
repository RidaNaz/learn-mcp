/**
 * Gives the server role app_rw (migration 0008) a fresh random password and
 * builds its connection string. The password is never shown.
 *
 *   npm run db:app-url
 *       dev branch: writes it into .env (git-ignored) as
 *       CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE, which is
 *       where `cf dev` and the tests look for the HYPERDRIVE binding's
 *       local database. (Locally, the binding connects straight to Neon.)
 *   npm run db:app-url:prod -- --create-hyperdrive
 *       live branch, first time: creates the Hyperdrive config
 *       learn-mcp-step-20 (query caching OFF) and prints only its id.
 *   npm run db:app-url:prod -- --hyperdrive <hyperdrive-id>
 *       live branch, later: ROTATES the password and updates that config.
 *   Add `--database HYPERDRIVE_ENTERPRISE` to any of these for a dedicated
 *   company's database (its own Hyperdrive config, learn-mcp-step-20-enterprise).
 *   Either way the URL never lands in a file or the terminal.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeTarget, ownerPool, ownerUrl, targetFromArgs } from "./db.ts";
import { runCf } from "./cf-cli.ts";

// Which tenant database: --database <binding>, default the shared HYPERDRIVE.
const target = targetFromArgs();
const LOCAL_KEY = target.localVar;
const HYPERDRIVE_NAME = target.hyperdriveName;
const create = process.argv.includes("--create-hyperdrive");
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
  // The password is passed directly to cf without a shell and is never printed.
  // Query caching is OFF: a cached answer is keyed by the SQL text and its
  // parameters, not by the transaction's app.tenant_id, so it could hand one
  // company another's rows (book lesson 19.9).
  const origin = [
    "--name", HYPERDRIVE_NAME,
    "--origin-scheme", "postgresql",
    "--origin-host", url.hostname,
    "--origin-port", url.port || "5432",
    "--origin-database", url.pathname.slice(1),
    "--origin-user", "app_rw",
    "--origin-password", password,
  ];
  let id = hyperdriveId;
  if (create) {
    const output = runCf(["hyperdrive", "create", ...origin]);
    id = output.match(/[0-9a-f]{32}/)?.[0];
    if (!id) throw new Error("cf did not return a Hyperdrive ID after creating the configuration.");
    runCf(["hyperdrive", "edit", id, "--caching-disabled", "true"]);
  } else {
    runCf(["hyperdrive", "replace", hyperdriveId!, ...origin, "--caching-disabled", "true"]);
  }
  console.log(`${create ? "Created" : "Updated"} Hyperdrive ${HYPERDRIVE_NAME} (id ${id}) for ${describeTarget(url)}, caching off`);
}
if (!(create || hyperdriveId)) {
  const file = join(import.meta.dirname, "..", ".env");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !l.startsWith(`${LOCAL_KEY}=`)) : [];
  while (lines.length && lines.at(-1) === "") lines.pop();
  lines.push(`${LOCAL_KEY}=${url.toString()}`, "");
  writeFileSync(file, lines.join("\n"));
  console.log(`Wrote ${LOCAL_KEY} for ${describeTarget(url)} into .env`);
}
