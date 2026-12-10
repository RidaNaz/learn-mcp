/**
 * Who is calling, for which company, on which tier: resolved ONCE per /mcp
 * request and handed to every tool, resource and prompt (TENANCY.md).
 *
 * The rules (AGENTS.md, "Multi-tenancy"):
 *  - the user and the company come ONLY from the verified access token; no
 *    tool, resource or prompt takes a user or company ID as input;
 *  - membership, role and the company's tier and status are read from D1 on
 *    EVERY request, so removing or demoting someone, or closing a company,
 *    takes effect on the very next call. Membership decides which company's
 *    data a call may touch; the role decides what the call may do there;
 *  - everything the server names for a company (KV keys, Durable Objects,
 *    background messages) is built here, from the context, never by hand.
 */

export type Role = "admin" | "member";
export type Tier = "shared" | "dedicated";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: Role;
  tier: Tier;
  /** The Hyperdrive binding that holds this company's data. Only the tenant router reads it. */
  databaseBinding: string;
  /** Ties together the log lines (and, later, background work) of one request. */
  requestId: string;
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

export type TenantResult = { ok: true; tenant: TenantContext } | { ok: false; reason: "no_claims" | "not_member" | "not_set_up" | "closed"; message: string };

const MESSAGES: Record<Exclude<TenantResult, { ok: true }>["reason"], string> = {
  no_claims: "This access token doesn't name a user and a company. Reconnect the connector to sign in again.",
  not_member: "You are no longer a member of the company this connection was made for. Ask its admin to invite you again, or reconnect and pick another company.",
  not_set_up: "This company isn't set up on Stockroom yet. Ask Stockroom support to finish setting it up, then try again.",
  closed: "This company's Stockroom account is closed, so it can't be used any more. Contact Stockroom support if this is a mistake.",
};

/**
 * Checks, in ONE query, that `userId` is still a member of `orgId` and that
 * the company is set up and open. Used for every /mcp request, for every new
 * or refreshed token, and (from step 12) before background work acts.
 */
export async function checkMembership(db: D1Database, userId: string, orgId: string, requestId: string): Promise<TenantResult> {
  const row = await db
    .prepare(
      `SELECT m."role", t."tier", t."databaseBinding", t."status"
         FROM "member" m LEFT JOIN "tenant" t ON t."orgId" = m."organizationId"
        WHERE m."userId" = ? AND m."organizationId" = ?`,
    )
    .bind(userId, orgId)
    .first<{ role: string; tier: Tier | null; databaseBinding: string | null; status: string | null }>();
  const refuse = (reason: keyof typeof MESSAGES): TenantResult => ({ ok: false, reason, message: MESSAGES[reason] });
  if (!row) return refuse("not_member");
  if (!row.tier || !row.databaseBinding) return refuse("not_set_up");
  if (row.status !== "active") return refuse("closed");
  return { ok: true, tenant: { orgId, userId, role: toRole(row.role), tier: row.tier, databaseBinding: row.databaseBinding, requestId } };
}

/**
 * Turns verified token claims into the request's TenantContext.
 * `claims` must already be verified (signature, issuer, audience, expiry).
 */
export async function resolveTenant(db: D1Database, claims: { sub?: unknown; [key: string]: unknown }, orgClaim: string, requestId: string): Promise<TenantResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims[orgClaim] === "string" ? (claims[orgClaim] as string) : undefined;
  if (!userId || !orgId) return { ok: false, reason: "no_claims", message: MESSAGES.no_claims };
  return checkMembership(db, userId, orgId, requestId);
}

// ── Names that carry the company ───────────────────────────────────────────
// Everything the server stores or sends for a company starts with
// `org:<orgId>`, built only from the context, so two companies can never share
// an entry and no tool input can choose someone else's.

const SEPARATOR = ":";

function checkPart(part: string, what: string): string {
  if (part.length === 0 || part.length > 128 || part.includes(SEPARATOR)) {
    // A ":" inside a part could make ("a:b") collide with ("a", "b").
    throw new Error(`Invalid ${what}: it must be 1-128 characters with no "${SEPARATOR}".`);
  }
  return part;
}

/** A Workers KV key for this company: tenantKey(ctx, "settings") → "org:<orgId>:settings". */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
  return ["org", checkPart(ctx.orgId, "company id"), ...parts.map((p) => checkPart(p, "key part"))].join(SEPARATOR);
}

/**
 * A Durable Object name (step 11): per user inside the company by default
 * ("org:<orgId>:user:<userId>"), or company-wide ("org:<orgId>").
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
  const company = ["org", checkPart(ctx.orgId, "company id")];
  return (scope === "user" ? [...company, "user", checkPart(ctx.userId, "user id")] : company).join(SEPARATOR);
}

/**
 * Travels with every queue message, Workflow run, task and event (steps 12 to
 * 15). The handler re-checks it with checkEnvelope() before touching data,
 * because the user may have been removed or demoted since the work began.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/**
 * A company's tier and database, WITHOUT any user (step 12). Background work
 * uses it only to record that work for a company was refused or failed, when
 * the user behind it may no longer be a member, so it has no user to check.
 * It never grants a user anything: writes for a user go through checkEnvelope().
 */
export async function companyDatabase(db: D1Database, orgId: string): Promise<Pick<TenantContext, "tier" | "databaseBinding"> | null> {
  const row = await db
    .prepare(`SELECT "tier", "databaseBinding" FROM "tenant" WHERE "orgId" = ?`)
    .bind(orgId)
    .first<{ tier: Tier | null; databaseBinding: string | null }>();
  return row?.tier && row.databaseBinding ? { tier: row.tier, databaseBinding: row.databaseBinding } : null;
}

/**
 * Step 15: every OPEN company and its database, for work that runs with no
 * person behind it (the event relay, under its own service identity). It
 * grants nothing to any user: deliveries to people re-check their membership.
 */
export async function openCompanies(db: D1Database): Promise<Array<{ orgId: string } & Pick<TenantContext, "tier" | "databaseBinding">>> {
  const { results } = await db
    .prepare(`SELECT "orgId", "tier", "databaseBinding" FROM "tenant" WHERE "status" = 'active' AND "tier" IS NOT NULL AND "databaseBinding" IS NOT NULL`)
    .all<{ orgId: string; tier: Tier; databaseBinding: string }>();
  return results;
}

/** Step 15: one company's database, only while the company is open. */
export async function openCompany(db: D1Database, orgId: string): Promise<Pick<TenantContext, "tier" | "databaseBinding"> | null> {
  const row = await db
    .prepare(`SELECT "tier", "databaseBinding", "status" FROM "tenant" WHERE "orgId" = ?`)
    .bind(orgId)
    .first<{ tier: Tier | null; databaseBinding: string | null; status: string | null }>();
  return row?.tier && row.databaseBinding && row.status === "active" ? { tier: row.tier, databaseBinding: row.databaseBinding } : null;
}

/** Rebuilds a fresh context from an envelope, with today's membership, role and tier. */
export function checkEnvelope(db: D1Database, envelope: TenantEnvelope): Promise<TenantResult> {
  return checkMembership(db, envelope.userId, envelope.orgId, envelope.requestId);
}
