/**
 * The operator's script for a company's row in the D1 `tenant` table
 * (TENANCY.md, sections 2 and 4). Changes go through this checked script,
 * never hand-typed SQL (book lesson 18.14).
 *
 *   npm run tenant:show
 *   npm run tenant:set -- <orgId> dedicated HYPERDRIVE_ENTERPRISE "reason"
 *   npm run tenant:set -- <orgId> shared HYPERDRIVE "reason"
 *   npm run tenant:set -- <orgId> closed "reason"
 *   add --local to change the local `wrangler dev` database instead of the live one
 *
 * It does NOT move data. Before moving a company to its own database, migrate
 * that database (npm run db:migrate) and load the company's rows into it; the
 * router starts sending its queries there the moment this row changes.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { targetFor, tenantTargets } from "./db.ts";

const args = process.argv.slice(2).filter((a) => a !== "--local");
const where = process.argv.includes("--local") ? "--local" : "--remote";
const database = /"database_name"\s*:\s*"([^"]+)"/.exec(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
)?.[1];
if (!database) throw new Error("Couldn't read the D1 database name from wrangler.jsonc.");

// Runs Wrangler with Node directly, with no shell in between: a shell (needed
// for `npx` on Windows) would split the SQL into words.
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const d1 = (sql: string) =>
  execFileSync(process.execPath, [wrangler, "d1", "execute", database, where, "--command", sql], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
// Values are checked against tight patterns below; quotes in the reason are doubled.
const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (args[0] === "show" || args.length === 0) {
  console.log(d1(`SELECT t."orgId", o."name", t."tier", t."databaseBinding", t."status", t."reason" FROM "tenant" t JOIN "organization" o ON o."id" = t."orgId"`));
  process.exit(0);
}

const [orgId, change, ...rest] = args;
if (!orgId || !/^[A-Za-z0-9_-]{1,64}$/.test(orgId)) fail("Give the company's id (letters, digits, _ and -).");

let sql: string;
if (change === "closed") {
  const reason = rest[0];
  if (!reason) fail("Say why the company is being closed.");
  sql = `UPDATE "tenant" SET "status" = 'closed', "reason" = ${quote(reason)}, "updatedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "orgId" = ${quote(orgId)}`;
} else if (change === "shared" || change === "dedicated") {
  const [binding, reason] = rest;
  if (!binding || !reason) fail(`Usage: npm run tenant:set -- <orgId> ${change} <binding> "reason"`);
  targetFor(binding); // a valid binding name
  if (!tenantTargets().some((t) => t.binding === binding)) fail(`wrangler.jsonc has no Hyperdrive binding ${binding}. Add it (and deploy) first.`);
  sql = `UPDATE "tenant" SET "tier" = ${quote(change)}, "databaseBinding" = ${quote(binding)}, "reason" = ${quote(reason)}, "updatedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "orgId" = ${quote(orgId)}`;
} else {
  fail("The change must be shared, dedicated or closed.");
}

d1(sql);
console.log(d1(`SELECT "orgId", "tier", "databaseBinding", "status", "reason" FROM "tenant" WHERE "orgId" = ${quote(orgId)}`));
