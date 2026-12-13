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

/** What seedCompany() loads: small and fixed, so tests can state exact numbers. */
export const FIXTURE = {
  suppliers: ["Al-Noor Foods", "Karachi Paints"],
  // sku: [name, supplier index, unit cost, reorder point, reorder quantity, on hand]
  products: {
    "RICE-5K": ["Basmati rice 5 kg", 0, 1500, 20, 100, 10],
    "OIL-1L": ["Cooking oil 1 L", 0, 450, 30, 120, 100],
    "PAINT-W4": ["White paint 4 L", 1, 3200, 5, 20, 0],
    "BRUSH-2": ["Paint brush 2 in", 1, 250, 10, 50, 40],
  } as Record<string, [string, number, number, number, number, number]>,
  /** Below their reorder point, or out: RICE-5K (low) and PAINT-W4 (out). */
  needReorder: ["PAINT-W4", "RICE-5K"],
};

/** Loads the fixture into `orgId` as the owner (a test company has no seed script). Returns how many products it added. */
export async function seedCompany(orgId: string, db: TenantDb = "shared"): Promise<number> {
  const sql = owner(db);
  const [have] = await sql.query(`SELECT count(*)::int AS n FROM public.product WHERE org_id = $1`, [orgId]);
  if (Number(have?.n) > 0) return 0;
  const supplierIds: string[] = [];
  for (const [i, name] of FIXTURE.suppliers.entries()) {
    const [row] = await sql.query(
      `INSERT INTO public.supplier (org_id, name, contact, lead_time_days, payment_terms) VALUES ($1, $2, $3, $4, 'Net 30') RETURNING id::text AS id`,
      [orgId, name, `${name.toLowerCase().replace(/ /g, ".")}@example.test`, i === 0 ? 5 : 10],
    );
    supplierIds.push(String(row!.id));
  }
  for (const [sku, [name, s, cost, point, qty, onHand]] of Object.entries(FIXTURE.products)) {
    const [p] = await sql.query(
      `INSERT INTO public.product (org_id, sku, name, unit, unit_cost, reorder_point, reorder_quantity, supplier_id) VALUES ($1, $2, $3, 'each', $4, $5, $6, $7::bigint) RETURNING id::text AS id`,
      [orgId, sku, name, cost, point, qty, supplierIds[s]],
    );
    if (onHand > 0) {
      await sql.query(`INSERT INTO public.stock_movement (org_id, product_id, quantity, reason, request_key, user_id) VALUES ($1, $2::bigint, $3, 'count', $4, 'seed')`, [orgId, p!.id, onHand, `seed:${orgId}:${sku}`]);
    }
  }
  return Object.keys(FIXTURE.products).length;
}

/** Removes everything a test company owns, children first. */
export async function dropCompany(orgId: string, db: TenantDb = "shared"): Promise<void> {
  const sql = owner(db);
  await sql.transaction([
    sql.query(`DELETE FROM public.audit_log WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.stock_movement WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.purchase_order_line WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.purchase_order WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.product WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.supplier WHERE org_id = $1`, [orgId]),
    sql.query(`DELETE FROM public.company_settings WHERE org_id = $1`, [orgId]),
  ]);
}
