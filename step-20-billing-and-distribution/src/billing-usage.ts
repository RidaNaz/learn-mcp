import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

export interface UsageSnapshot {
  period: string;
  used: number;
  limit: number;
  remaining: number;
}

export type Reservation =
  | (UsageSnapshot & { allowed: true })
  | (UsageSnapshot & { allowed: false });

export class BillingUsage extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS monthly_usage (
        period TEXT PRIMARY KEY,
        used INTEGER NOT NULL CHECK (used >= 0)
      );
    `);
  }

  /** Reserves one unit before work starts; one object serializes concurrent calls for the company. */
  reserve(period: string, limit: number): Reservation {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error("Usage period must be YYYY-MM.");
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Usage limit must be a positive safe integer.");

    return this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM monthly_usage WHERE period < ?", period);
      const current = this.sql.exec<{ used: number }>(
        "SELECT used FROM monthly_usage WHERE period = ?",
        period,
      ).toArray()[0]?.used ?? 0;

      if (current >= limit) return this.snapshot(period, current, limit, false);

      this.sql.exec(
        `INSERT INTO monthly_usage (period, used) VALUES (?, 1)
         ON CONFLICT (period) DO UPDATE SET used = used + 1`,
        period,
      );
      return this.snapshot(period, current + 1, limit, true);
    });
  }

  get(period: string, limit: number): UsageSnapshot {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error("Usage period must be YYYY-MM.");
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Usage limit must be a positive safe integer.");
    const used = this.sql.exec<{ used: number }>(
      "SELECT used FROM monthly_usage WHERE period = ?",
      period,
    ).toArray()[0]?.used ?? 0;
    return this.snapshot(period, used, limit);
  }

  private snapshot(period: string, used: number, limit: number, allowed: boolean): Reservation;
  private snapshot(period: string, used: number, limit: number): UsageSnapshot;
  private snapshot(period: string, used: number, limit: number, allowed?: boolean): UsageSnapshot | Reservation {
    const value = { period, used, limit, remaining: Math.max(0, limit - used) };
    if (allowed === undefined) return value;
    return allowed ? { ...value, allowed: true } : { ...value, allowed: false };
  }
}

export function billingUsageFor(
  namespace: DurableObjectNamespace<BillingUsage>,
  tenant: Pick<TenantContext, "orgId" | "userId">,
): DurableObjectStub<BillingUsage> {
  return namespace.getByName(tenantObjectName(tenant, "company"));
}
