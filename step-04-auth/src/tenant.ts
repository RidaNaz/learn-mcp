/**
 * Who is calling, and for which company: resolved once per /mcp request.
 *
 * The rules (AGENTS.md, "Multi-tenancy"):
 *  - the user and the company come ONLY from the verified access token;
 *    no tool, resource or prompt takes a user or company ID as input;
 *  - membership and role are looked up in D1 on EVERY request, so removing
 *    or demoting someone takes effect on their very next call.
 */

export type Role = "admin" | "member";

export interface Tenant {
  userId: string;
  orgId: string;
  role: Role;
}

export interface Membership {
  organizationId: string;
  role: string;
}

/** All companies a user belongs to, oldest membership first. */
export async function listMemberships(db: D1Database, userId: string): Promise<Membership[]> {
  const { results } = await db
    .prepare(`SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" ASC`)
    .bind(userId)
    .all<Membership>();
  return results;
}

/**
 * Better Auth stores roles as a comma-separated string (a member can hold
 * several). Anyone holding admin or owner counts as an admin here.
 */
export function toRole(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

export type TenantResult = { ok: true; tenant: Tenant } | { ok: false; message: string };

/**
 * Turns verified token claims into a Tenant, checking the membership in D1.
 * `claims` must already be verified (signature, issuer, audience, expiry).
 */
export async function resolveTenant(db: D1Database, claims: { sub?: unknown; [key: string]: unknown }, orgClaim: string): Promise<TenantResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims[orgClaim] === "string" ? (claims[orgClaim] as string) : undefined;
  if (!userId || !orgId) {
    return { ok: false, message: "This access token doesn't name a user and a company. Reconnect the connector to sign in again." };
  }

  const row = await db
    .prepare(`SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return {
      ok: false,
      message: "You are no longer a member of the company this connection was made for. Ask its admin to invite you again, or reconnect and pick another company.",
    };
  }
  return { ok: true, tenant: { userId, orgId, role: toRole(row.role) } };
}

/** Every KV key for a user's notes starts with this, built from the verified tenant only. */
export function notesPrefix(tenant: Tenant): string {
  return `org:${tenant.orgId}:user:${tenant.userId}:note:`;
}
