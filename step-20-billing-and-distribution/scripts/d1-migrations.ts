import { AUTH_DATABASE } from "../cloudflare.config.ts";
import { runCf } from "./cf-cli.ts";

if (AUTH_DATABASE.id.startsWith("REPLACE_WITH_")) {
  throw new Error("Set the D1 database ID in cloudflare.config.ts before applying auth migrations.");
}

const args = [
  "d1",
  "migrations",
  "apply",
  AUTH_DATABASE.id,
  "--dir",
  "migrations",
];

if (process.argv.includes("--local")) args.push("--local");

process.stdout.write(runCf(args));
