/**
 * Each company's own settings (book lesson 19.11): rules as data, per company,
 * with no per-company code and no default in code.
 *
 *  - Neon is the source of truth: public.company_settings, one row per
 *    company, under forced row-level security (migration 0010), read and
 *    written in forTenant() like every other business query.
 *  - Workers KV caches the row under tenantKey(ctx, "settings") =
 *    "org:<orgId>:settings", so a busy company doesn't hit the database for
 *    every call. The key is built from the verified context, never from input.
 *  - An update writes Neon first, then deletes the cached entry. KV is
 *    eventually consistent, so another location may serve the old value for
 *    up to about a minute (TENANCY.md, section 5); the TTL bounds it anyway.
 */
import type { SalesDb, Tx } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

export const CURRENCIES = ["PKR", "USD", "AED", "SAR", "GBP", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];

export interface CompanySettings {
  currency: Currency;
  fiscal_year_start_month: number;
  sales_threshold: number;
  /** Step 15: the monthly sales target behind sales.threshold_reached, or null for none. */
  monthly_sales_target: number | null;
  updated_at: string;
}

export type SettingsChange = Partial<Pick<CompanySettings, "currency" | "fiscal_year_start_month" | "sales_threshold">> & {
  /** Step 15: a new monthly sales target; 0 removes it (no threshold event). Leave out to keep it. */
  monthly_sales_target?: number;
};

/** Thrown when a change can't be saved; the message is for the model. */
export class SettingsRejected extends Error {}

const CACHE_SECONDS = 300;
const CACHE_VERSION = 2; // step 15 added monthly_sales_target. Bump if the cached shape changes, so old entries are ignored

export const SETTINGS_SQL = {
  read: `SELECT currency, fiscal_year_start_month::int AS fiscal_year_start_month, sales_threshold::float8 AS sales_threshold, monthly_sales_target::float8 AS monthly_sales_target,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
           FROM company_settings WHERE org_id = $1`,
  // The first save creates the row with all three settings ...
  insert: `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, monthly_sales_target)
           VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN NULLIF($7::numeric, 0) END)
           RETURNING currency, fiscal_year_start_month::int AS fiscal_year_start_month, sales_threshold::float8 AS sales_threshold, monthly_sales_target::float8 AS monthly_sales_target,
                     to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`,
  // ... later saves change only what was given (NULL = keep the current value).
  update: `UPDATE company_settings SET
             currency = COALESCE($2, currency),
             fiscal_year_start_month = COALESCE($3, fiscal_year_start_month),
             sales_threshold = COALESCE($4, sales_threshold),
             -- $6 says whether a target was given at all; 0 clears it.
             monthly_sales_target = CASE WHEN $6::boolean THEN NULLIF($7::numeric, 0) ELSE monthly_sales_target END,
             updated_at = now(),
             updated_by = $5
           WHERE org_id = $1
           RETURNING currency, fiscal_year_start_month::int AS fiscal_year_start_month, sales_threshold::float8 AS sales_threshold, monthly_sales_target::float8 AS monthly_sales_target,
                     to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`,
} as const;

async function readRow(tx: Tx, orgId: string): Promise<CompanySettings | null> {
  const [row] = await tx.rows<CompanySettings>(SETTINGS_SQL.read, [orgId]);
  return row ?? null;
}

/** The company's settings, from the cache if there, else from Neon (then cached). Null if never set. */
export async function getSettings(sales: SalesDb, kv: KVNamespace, ctx: TenantContext): Promise<CompanySettings | null> {
  const key = tenantKey(ctx, "settings");
  const cached = await kv.get<{ v: number; settings: CompanySettings }>(key, "json");
  if (cached?.v === CACHE_VERSION) return cached.settings;

  const settings = await sales.forTenant(ctx, (tx) => readRow(tx, ctx.orgId), { readOnly: true });
  // Only a real row is cached: "not set yet" must show the admin's first save at once.
  if (settings) await kv.put(key, JSON.stringify({ v: CACHE_VERSION, settings }), { expirationTtl: CACHE_SECONDS });
  return settings;
}

/** Saves a change (admins only: the caller checks the role), then drops the cached copy. */
export async function saveSettings(sales: SalesDb, kv: KVNamespace, ctx: TenantContext, change: SettingsChange): Promise<CompanySettings> {
  const saved = await sales.forTenant(ctx, async (tx) => {
    const existing = await readRow(tx, ctx.orgId);
    const missing = (["currency", "fiscal_year_start_month", "sales_threshold"] as const).filter((k) => change[k] === undefined);
    if (!existing && missing.length) {
      throw new SettingsRejected(`This company has no settings yet, so the first save must set all three. Missing: ${missing.join(", ")}.`);
    }
    const target = change.monthly_sales_target;
    const params = [ctx.orgId, change.currency ?? null, change.fiscal_year_start_month ?? null, change.sales_threshold ?? null, ctx.userId, target !== undefined, target ?? null];
    const [row] = existing
      ? await tx.rows<CompanySettings>(SETTINGS_SQL.update, params)
      : await tx.rows<CompanySettings>(SETTINGS_SQL.insert, params);
    return row!;
  });
  await kv.delete(tenantKey(ctx, "settings"));
  return saved;
}
