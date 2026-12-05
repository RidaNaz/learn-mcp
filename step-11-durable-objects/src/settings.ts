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
  updated_at: string;
}

export type SettingsChange = Partial<Pick<CompanySettings, "currency" | "fiscal_year_start_month" | "sales_threshold">>;

/** Thrown when a change can't be saved; the message is for the model. */
export class SettingsRejected extends Error {}

const CACHE_SECONDS = 300;
const CACHE_VERSION = 1; // bump if the cached shape changes, so old entries are ignored

export const SETTINGS_SQL = {
  read: `SELECT currency, fiscal_year_start_month::int AS fiscal_year_start_month, sales_threshold::float8 AS sales_threshold,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
           FROM company_settings WHERE org_id = $1`,
  // The first save creates the row with all three settings ...
  insert: `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING currency, fiscal_year_start_month::int AS fiscal_year_start_month, sales_threshold::float8 AS sales_threshold,
                     to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`,
  // ... later saves change only what was given (NULL = keep the current value).
  update: `UPDATE company_settings SET
             currency = COALESCE($2, currency),
             fiscal_year_start_month = COALESCE($3, fiscal_year_start_month),
             sales_threshold = COALESCE($4, sales_threshold),
             updated_at = now(),
             updated_by = $5
           WHERE org_id = $1
           RETURNING currency, fiscal_year_start_month::int AS fiscal_year_start_month, sales_threshold::float8 AS sales_threshold,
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
    const params = [ctx.orgId, change.currency ?? null, change.fiscal_year_start_month ?? null, change.sales_threshold ?? null, ctx.userId];
    const [row] = existing
      ? await tx.rows<CompanySettings>(SETTINGS_SQL.update, params)
      : await tx.rows<CompanySettings>(SETTINGS_SQL.insert, params);
    return row!;
  });
  await kv.delete(tenantKey(ctx, "settings"));
  return saved;
}
