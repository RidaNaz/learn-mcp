/**
 * Shared bits for the database scripts (run with Node, never in the Worker).
 *
 * There is one business database per Hyperdrive binding in cloudflare.config.ts
 * (TENANCY.md): HYPERDRIVE is the shared one, HYPERDRIVE_<NAME> a dedicated
 * one. Each script works on one of them, picked with `--database <binding>`
 * (default HYPERDRIVE), or on all of them (db:migrate). For each binding the
 * names follow one pattern, so nothing is listed twice:
 *
 *   binding                  HYPERDRIVE_ENTERPRISE
 *   owner URL (env file)     DATABASE_OWNER_URL_ENTERPRISE
 *   local Hyperdrive (.env)  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE
 *   Hyperdrive config name   learn-mcp-step-21-enterprise
 *
 * The owner URLs come from the git-ignored .env (dev branches) or a temporary
 * .env.production (live branches). The scripts connect as the Neon OWNER role.
 */
import { Pool } from "@neondatabase/serverless";
import { HYPERDRIVE_CONFIGS, STAGING_HYPERDRIVE_CONFIGS } from "./resource-config.ts";

function configs() {
  return process.argv.includes("--staging") ? STAGING_HYPERDRIVE_CONFIGS : HYPERDRIVE_CONFIGS;
}

export interface Target {
  binding: string;
  ownerVar: string;
  localVar: string;
  hyperdriveName: string;
  hyperdriveId: string;
}

/** The names that go with one Hyperdrive binding. */
export function targetFor(binding: string): Target {
  const config = Object.entries(configs()).find(([name]) => name === binding)?.[1];
  if (!config) throw new Error(`"${binding}" isn't a configured tenant database binding.`);
  const suffix = binding === "HYPERDRIVE" ? undefined : binding.slice("HYPERDRIVE_".length);
  return {
    binding,
    ownerVar: suffix ? `DATABASE_OWNER_URL_${suffix}` : "DATABASE_OWNER_URL",
    localVar: `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`,
    hyperdriveName: config.name,
    hyperdriveId: config.id,
  };
}

/** The target named by `--database <binding>`, or the shared database. */
export function targetFromArgs(argv = process.argv): Target {
  const i = argv.indexOf("--database");
  return targetFor(i > 0 ? (argv[i + 1] ?? "") : "HYPERDRIVE");
}

/** Every tenant database the Worker is bound to, from cloudflare.config.ts. */
export function tenantTargets(): Target[] {
  return Object.keys(configs()).map((binding) => targetFor(binding));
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
