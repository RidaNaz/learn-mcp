/**
 * Test-only database access on the Neon dev branches (the shared one, and the
 * dedicated enterprise one).
 *
 *  - owner(): the OWNER role (BYPASSRLS), to seed and remove test companies
 *    and to read the catalog. The Worker under test never gets it.
 *  - asApp(): the Worker's own role, app_rw, through the same HYPERDRIVE
 *    binding the Worker uses, to try things directly against the policies.
 */
import { env } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";
import { Client } from "pg";

/** Which tenant database: the shared one, or the dedicated (enterprise) one. */
export type TenantDb = "shared" | "enterprise";

const ownerUrls = env as unknown as { TEST_DATABASE_OWNER_URL: string; TEST_DATABASE_OWNER_URL_ENTERPRISE: string };
export const owner = (db: TenantDb = "shared") =>
  neon(db === "shared" ? ownerUrls.TEST_DATABASE_OWNER_URL : ownerUrls.TEST_DATABASE_OWNER_URL_ENTERPRISE);

/** A raw connection as app_rw, to the shared or the enterprise database. The caller must end() it. */
export async function appConnection(db: TenantDb = "shared"): Promise<Client> {
  const client = new Client({ connectionString: (db === "shared" ? env.HYPERDRIVE : env.HYPERDRIVE_ENTERPRISE).connectionString });
  client.on("error", () => {});
  await client.connect();
  return client;
}

/**
 * Runs one statement as app_rw in its own transaction, with the company set
 * the way forTenant() sets it, or with NO company when orgId is null.
 */
export async function asApp<T = Record<string, unknown>>(orgId: string | null, text: string, params: unknown[] = []): Promise<T[]> {
  const client = await appConnection();
  try {
    await client.query("BEGIN");
    if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await client.query(text, params);
    await client.query("COMMIT");
    return rows as T[];
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

/** Copies the demo company's sales into `orgId` (migration 0006). */
export async function seedCompany(orgId: string, db: TenantDb = "shared"): Promise<number> {
  const [row] = await owner(db).query(`SELECT public.copy_demo_company($1) AS copied`, [orgId]);
  return Number(row?.copied ?? 0);
}

/** Removes everything a test company owns, children first. */
export async function dropCompany(orgId: string, db: TenantDb = "shared"): Promise<void> {
  const sql = owner(db);
  await sql.transaction([
    sql.query(`DELETE FROM public.billing_webhook_events WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.billing_accounts WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.billing_checkout_sessions WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.billing_stripe_customers WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.audit_log WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.event_outbox WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.policy_passages WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.policy_documents WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.import_rows WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.order_items WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.orders WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.imports WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.sales_reports WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.products WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.categories WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.customers WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM staging.flat_sales WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.company_settings WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.company_playbook WHERE org_id = $1`, [orgId]),
  ]);
}

/** The demo data's full year. */
export const YEAR = { from: "2025-12-01", to: "2026-11-30" };
/** Totals of the demo company, computed independently from staging.sales_1nf in NOTES.md. */
export const DEMO = { orders: 217, orderLines: 534, customers: 12, products: 17, categories: 5, revenue: 5_904_115 };
