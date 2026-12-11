-- 0002: the tenant directory (TENANCY.md, section 2).
--
-- One row per company: which tier it is on, which database binding serves it,
-- and whether it is still open. The router reads it BEFORE it knows which
-- business database to open, so it lives here, beside Better Auth's
-- `organization` table, not in a business database.
--
--  - tier: 'shared' (shared Neon tables with row-level security) or
--    'dedicated' (its own Neon project, behind its own Hyperdrive config).
--  - database_binding: the name of a Hyperdrive binding declared in
--    cloudflare.config.ts. The router only accepts names it knows; this value never
--    comes from a request.
--  - status: 'closed' refuses every call and every new or refreshed token.
--  - reason: why a company was moved to 'dedicated' or closed (lesson 19.7:
--    "only for a reason you can write down").
CREATE TABLE "tenant" (
  "orgId" TEXT PRIMARY KEY NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "tier" TEXT NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'dedicated')),
  "databaseBinding" TEXT NOT NULL DEFAULT 'HYPERDRIVE' CHECK ("databaseBinding" GLOB 'HYPERDRIVE*'),
  "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'closed')),
  "reason" TEXT,
  "updatedAt" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- A shared company must use the shared binding, and a dedicated one never may.
  CHECK (("tier" = 'shared') = ("databaseBinding" = 'HYPERDRIVE'))
);

-- Every company that already exists starts on the shared tier.
INSERT INTO "tenant" ("orgId") SELECT "id" FROM "organization";

-- Every NEW company (a sign-up's personal company, or one an admin creates)
-- gets its shared row in the same statement that creates it, so there is never
-- a company the router doesn't know about. The database does this, not app
-- code, so no code path can forget it.
CREATE TRIGGER "tenant_for_new_organization"
AFTER INSERT ON "organization"
BEGIN
  INSERT INTO "tenant" ("orgId") VALUES (NEW."id");
END;
