import { AUTH_DATABASE, STAGING_AUTH_DATABASE } from "./resource-config.ts";
import { runCf } from "./cf-cli.ts";

const database = process.argv.includes("--staging") ? STAGING_AUTH_DATABASE : AUTH_DATABASE;
if (database.id.startsWith("REPLACE_WITH_")) {
  throw new Error("Set the D1 database ID in cloudflare.config.ts before applying auth migrations.");
}

const args = [
  "d1",
  "migrations",
  "apply",
  database.id,
  "--dir",
  "migrations",
];

if (process.argv.includes("--local")) args.push("--local");

process.stdout.write(runCf(args));
