/**
 * Test-only access to the Neon dev branch as the OWNER role, to seed a test
 * company with the demo data and to remove it afterwards. The Worker under
 * test never gets this connection: it only has the read-only DATABASE_URL.
 */
import { env } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";

export const owner = () => neon((env as unknown as { TEST_DATABASE_OWNER_URL: string }).TEST_DATABASE_OWNER_URL);

/** Copies the demo company's sales into `orgId` (migration 0006). */
export async function seedCompany(orgId: string): Promise<number> {
  const [row] = await owner().query(`SELECT public.copy_demo_company($1) AS copied`, [orgId]);
  return Number(row?.copied ?? 0);
}

/** Removes everything a test company owns, children first. */
export async function dropCompany(orgId: string): Promise<void> {
  const sql = owner();
  await sql.transaction([
    sql.query(`DELETE FROM public.order_items WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.orders WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.products WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.categories WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.customers WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM staging.flat_sales WHERE org_id = $1`, [orgId]),
  ]);
}

/** The demo data's full year. */
export const YEAR = { from: "2025-12-01", to: "2026-11-30" };
/** Totals of the demo company, computed independently from staging.sales_1nf in NOTES.md. */
export const DEMO = { orders: 217, orderLines: 534, customers: 12, products: 17, categories: 5, revenue: 5_904_115 };
