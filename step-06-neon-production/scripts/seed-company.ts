/**
 * Copies the demo company's year of sales into one real company, so a
 * signed-in account has data to ask about.
 *
 *   npm run db:seed -- <organizationId>        dev branch
 *   npm run db:seed:prod -- <organizationId>   the live step-06 branch
 *
 * The organization ID is the company's ID in the auth database (D1), shown on
 * the /company page or with:
 *   npx wrangler d1 execute auth-step-06 --remote --command "SELECT id, name FROM organization"
 */
import { describeTarget, ownerPool, ownerUrl } from "./db.ts";

const orgId = process.argv[2];
if (!orgId || !/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || orgId === "demo") {
  console.error("Usage: npm run db:seed -- <organizationId>   (letters, digits, _ and -, up to 64)");
  process.exit(1);
}

const pool = ownerPool();
try {
  const { rows } = await pool.query<{ copied: number }>(`SELECT public.copy_demo_company($1) AS copied`, [orgId]);
  const copied = rows[0]?.copied ?? 0;
  console.log(
    copied > 0
      ? `Copied ${copied} orders into company ${orgId} on ${describeTarget(ownerUrl())}.`
      : `Company ${orgId} already has data; nothing was changed.`,
  );
} finally {
  await pool.end();
}
