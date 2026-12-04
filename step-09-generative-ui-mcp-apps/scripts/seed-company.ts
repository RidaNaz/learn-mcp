/**
 * Copies the demo company's year of sales into one real company, so a
 * signed-in account has data to ask about.
 *
 *   npm run db:seed -- <organizationId>        shared dev database
 *   npm run db:seed:prod -- <organizationId>   shared live database
 *   add --database HYPERDRIVE_ENTERPRISE       a dedicated company's database instead
 *
 * The organization ID is the company's ID in the auth database (D1), shown on
 * the /company page or with:
 *   npx wrangler d1 execute learn-mcp-step-09-auth --remote --command "SELECT id, name FROM organization"
 */
import { describeTarget, ownerPool, ownerUrl, targetFromArgs } from "./db.ts";

const target = targetFromArgs();

const orgId = process.argv[2];
if (!orgId || !/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || orgId === "demo") {
  console.error("Usage: npm run db:seed -- <organizationId>   (letters, digits, _ and -, up to 64)");
  process.exit(1);
}

const pool = ownerPool(target);
try {
  const { rows } = await pool.query<{ copied: number }>(`SELECT public.copy_demo_company($1) AS copied`, [orgId]);
  const copied = rows[0]?.copied ?? 0;
  console.log(
    copied > 0
      ? `Copied ${copied} orders into company ${orgId} on ${describeTarget(ownerUrl(target))}.`
      : `Company ${orgId} already has data; nothing was changed.`,
  );
} finally {
  await pool.end();
}
