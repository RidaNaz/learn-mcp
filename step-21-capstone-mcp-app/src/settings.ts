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
import type { TenantDb, Tx } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

export const CURRENCIES = ["PKR", "USD", "AED", "SAR", "GBP", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];

export interface CompanySettings {
  currency: Currency;
  /** A purchase order at or above this total needs a manager; below it staff may approve their own. 0 = a manager approves every order. */
  approval_limit: number;
  updated_at: string;
}

export type SettingsChange = Partial<Pick<CompanySettings, "currency" | "approval_limit">>;

/** Thrown when a change can't be saved; the message is for the model. */
export class SettingsRejected extends Error {}

const CACHE_SECONDS = 300;
const CACHE_VERSION = 3; // step 21 changed the shape. Bump if the cached shape changes, so old entries are ignored

const COLUMNS = `currency, approval_limit::float8 AS approval_limit, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`;

export const SETTINGS_SQL = {
  read: `SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`,
  // The first save creates the row; $3 is null when only the currency was given (the limit then starts at 0) ...
  insert: `INSERT INTO company_settings (org_id, currency, approval_limit, updated_by) VALUES ($1, $2, COALESCE($3::numeric, 0), $4) RETURNING ${COLUMNS}`,
  // ... later saves change only what was given (NULL = keep the current value).
  update: `UPDATE company_settings SET currency = COALESCE($2, currency), approval_limit = COALESCE($3::numeric, approval_limit), updated_at = now(), updated_by = $4
            WHERE org_id = $1 RETURNING ${COLUMNS}`,
} as const;

async function readRow(tx: Tx, orgId: string): Promise<CompanySettings | null> {
  const [row] = await tx.rows<CompanySettings>(SETTINGS_SQL.read, [orgId]);
  return row ?? null;
}

/** The company's settings, from the cache if there, else from Neon (then cached). Null if never set. */
export async function getSettings(inventory: TenantDb, kv: KVNamespace, ctx: TenantContext): Promise<CompanySettings | null> {
  const key = tenantKey(ctx, "settings");
  const cached = await kv.get<{ v: number; settings: CompanySettings }>(key, "json");
  if (cached?.v === CACHE_VERSION) return cached.settings;

  const settings = await inventory.forTenant(ctx, (tx) => readRow(tx, ctx.orgId), { readOnly: true });
  // Only a real row is cached: "not set yet" must show the admin's first save at once.
  if (settings) await kv.put(key, JSON.stringify({ v: CACHE_VERSION, settings }), { expirationTtl: CACHE_SECONDS });
  return settings;
}

/** Saves a change (managers only: the caller checks the role), then drops the cached copy. */
export async function saveSettings(inventory: TenantDb, kv: KVNamespace, ctx: TenantContext, change: SettingsChange): Promise<CompanySettings> {
  const saved = await inventory.forTenant(ctx, async (tx) => {
    const existing = await readRow(tx, ctx.orgId);
    if (!existing && change.currency === undefined) {
      throw new SettingsRejected("This company has no settings yet, so the first save must include the currency (PKR, USD, AED, SAR, GBP or EUR).");
    }
    const params = [ctx.orgId, change.currency ?? null, change.approval_limit ?? null, ctx.userId];
    const [row] = existing ? await tx.rows<CompanySettings>(SETTINGS_SQL.update, params) : await tx.rows<CompanySettings>(SETTINGS_SQL.insert, params);
    return row!;
  });
  await kv.delete(tenantKey(ctx, "settings"));
  return saved;
}
