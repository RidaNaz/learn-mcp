/**
 * Gives the read-only app_reader role (migration 0007) a fresh random password
 * and builds the Worker's DATABASE_URL from it. The password is never shown.
 *
 *   npm run db:app-url
 *       dev branch: writes DATABASE_URL into .dev.vars (git-ignored)
 *   npm run db:app-url:prod | npx wrangler secret put DATABASE_URL
 *       live branch: prints the URL straight into the Worker secret.
 *       This ROTATES the password, so always pipe it into the secret at once.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeTarget, ownerPool, ownerUrl } from "./db.ts";

const print = process.argv.includes("--print");
// Hex only, so it is safe to place inside the SQL string below.
const password = randomBytes(24).toString("hex");

const pool = ownerPool();
try {
  await pool.query(`ALTER ROLE app_reader WITH LOGIN PASSWORD '${password}'`);
} finally {
  await pool.end();
}

const url = ownerUrl();
url.username = "app_reader";
url.password = password;

if (print) {
  process.stdout.write(url.toString());
} else {
  const file = join(import.meta.dirname, "..", ".dev.vars");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !l.startsWith("DATABASE_URL=")) : [];
  while (lines.length && lines.at(-1) === "") lines.pop();
  lines.push(`DATABASE_URL=${url.toString()}`, "");
  writeFileSync(file, lines.join("\n"));
  console.log(`Wrote DATABASE_URL for ${describeTarget(url)} into .dev.vars`);
}
