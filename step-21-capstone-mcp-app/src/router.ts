/**
 * The tenant router: the ONE place that turns a tenant context into a business
 * database (TENANCY.md, section 2).
 *
 *  - Shared-tier companies use HYPERDRIVE: the shared Neon database, where
 *    forced row-level security keeps companies apart.
 *  - A dedicated company uses its own HYPERDRIVE_<NAME> binding: a Hyperdrive
 *    config in front of its own Neon project.
 *
 * Either way the result is the same TenantDb: the same app_rw role, the same
 * forTenant() transaction with the company set, the same SQL. So no tool knows
 * which tier it is using, and if a company were ever routed to the wrong
 * database, the company set in the transaction would still match no rows there.
 *
 * The binding name comes from the company's row in the D1 `tenant` table,
 * never from a request, and must be a Hyperdrive binding this Worker really
 * has. Adding a dedicated company is configuration (a cloudflare.config.ts binding
 * and its D1 row), not a code change here.
 */
import { tenantDb, type TenantDb } from "./db";
import type { TenantContext } from "./tenant";

const BINDING = /^HYPERDRIVE(?:_[A-Z0-9]+)?$/;

/** Thrown when a company's database can't be reached through this Worker. */
export class NoTenantDatabase extends Error {}

function isHyperdrive(value: unknown): value is Hyperdrive {
  return typeof value === "object" && value !== null && typeof (value as Hyperdrive).connectionString === "string";
}

/** The Hyperdrive binding for this company, after checking it against its tier. */
export function hyperdriveFor(env: Env, ctx: Pick<TenantContext, "tier" | "databaseBinding">): Hyperdrive {
  const { tier, databaseBinding } = ctx;
  // The D1 table enforces this too; checking again here costs nothing.
  const tierMatches = tier === "shared" ? databaseBinding === "HYPERDRIVE" : tier === "dedicated" && databaseBinding !== "HYPERDRIVE";
  if (!BINDING.test(databaseBinding) || !tierMatches) {
    throw new NoTenantDatabase(`Company is on tier '${tier}' with binding '${databaseBinding}', which don't go together.`);
  }
  const binding = (env as unknown as Record<string, unknown>)[databaseBinding];
  if (!isHyperdrive(binding)) throw new NoTenantDatabase(`This Worker has no Hyperdrive binding '${databaseBinding}'.`);
  return binding;
}

/** The business database for this request's company. */
export function databaseFor(env: Env, ctx: Pick<TenantContext, "tier" | "databaseBinding">): TenantDb {
  return tenantDb(hyperdriveFor(env, ctx).connectionString);
}

/** The shared database also holds the narrow Stripe-ID routing registry. */
export function sharedDatabase(env: Env): TenantDb {
  return tenantDb(env.HYPERDRIVE.connectionString);
}
