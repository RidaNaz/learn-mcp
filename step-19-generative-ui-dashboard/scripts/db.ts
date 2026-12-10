/**
 * Shared bits for the database scripts (run with Node, never in the Worker).
 *
 * There is one business database per Hyperdrive binding in wrangler.jsonc
 * (TENANCY.md): HYPERDRIVE is the shared one, HYPERDRIVE_<NAME> a dedicated
 * one. Each script works on one of them, picked with `--database <binding>`
 * (default HYPERDRIVE), or on all of them (db:migrate). For each binding the
 * names follow one pattern, so nothing is listed twice:
 *
 *   binding                  HYPERDRIVE_ENTERPRISE
 *   owner URL (env file)     DATABASE_OWNER_URL_ENTERPRISE
 *   local Hyperdrive (.env)  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE
 *   Hyperdrive config name   learn-mcp-step-19-enterprise
 *                            (learn-mcp-step-19-staging-enterprise with --env staging)
 *
 * The owner URLs come from the git-ignored .env (dev branches), a temporary
 * .env.staging (step 18: the staging branches) or a temporary .env.production
 * (live branches). The scripts connect as the Neon OWNER role.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "@neondatabase/serverless";

export interface Target {
  binding: string;
  ownerVar: string;
  localVar: string;
  hyperdriveName: string;
}

const wranglerText = () => readFileSync(join(import.meta.dirname, "..", "wrangler.jsonc"), "utf8");

/**
 * Step 18: the Wrangler environment a script works for, from `--env <name>`.
 * Only staging has its own Hyperdrive config names; production uses the plain
 * Worker name, and dev has no Hyperdrive config (it connects from .env).
 */
export function envFromArgs(argv = process.argv): "staging" | null {
  const i = argv.indexOf("--env");
  if (i < 0) return null;
  if (argv[i + 1] !== "staging") throw new Error('--env takes "staging" (production uses no --env).');
  return "staging";
}

/** The names that go with one Hyperdrive binding. */
export function targetFor(binding: string, env: "staging" | null = envFromArgs()): Target {
  const match = /^HYPERDRIVE(?:_([A-Z0-9]+))?$/.exec(binding);
  if (!match) throw new Error(`"${binding}" isn't a tenant database binding: use HYPERDRIVE or HYPERDRIVE_<NAME>.`);
  const suffix = match[1];
  const base = /"name"\s*:\s*"([^"]+)"/.exec(wranglerText())?.[1];
  const worker = base && env ? `${base}-${env}` : base;
  if (!worker) throw new Error("Couldn't read the Worker name from wrangler.jsonc.");
  return {
    binding,
    ownerVar: suffix ? `DATABASE_OWNER_URL_${suffix}` : "DATABASE_OWNER_URL",
    localVar: `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`,
    hyperdriveName: suffix ? `${worker}-${suffix.toLowerCase()}` : worker,
  };
}

/** The target named by `--database <binding>`, or the shared database. */
export function targetFromArgs(argv = process.argv): Target {
  const i = argv.indexOf("--database");
  return targetFor(i > 0 ? (argv[i + 1] ?? "") : "HYPERDRIVE");
}

/** Every tenant database the Worker is bound to, from wrangler.jsonc. */
export function tenantTargets(): Target[] {
  // Each environment repeats the same bindings, so keep each name once.
  const bindings = [...new Set([...wranglerText().matchAll(/"binding"\s*:\s*"(HYPERDRIVE[A-Z0-9_]*)"/g)].map((m) => m[1]!))];
  if (!bindings.includes("HYPERDRIVE")) throw new Error("wrangler.jsonc has no HYPERDRIVE binding.");
  return bindings.map((b) => targetFor(b));
}

export function ownerUrl(target: Target = targetFor("HYPERDRIVE")): URL {
  const raw = process.env[target.ownerVar];
  if (!raw) {
    throw new Error(`${target.ownerVar} is not set. Put the Neon owner connection string for ${target.binding} in .env (see .env.example).`);
  }
  return new URL(raw);
}

/** A WebSocket connection pool: needed for multi-statement migration files and transactions. */
export function ownerPool(target?: Target): Pool {
  return new Pool({ connectionString: ownerUrl(target).toString() });
}

/** Which database we're talking to, without the password. */
export function describeTarget(url: URL): string {
  return `${url.username}@${url.hostname.split(".")[0]}${url.pathname}`;
}
