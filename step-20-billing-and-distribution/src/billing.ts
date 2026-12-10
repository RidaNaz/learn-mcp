import type { Tx } from "./db";

// Learner-approved demo values; validate margins from measured costs before any live billing.
export const PLANS = {
  free: { name: "Free", monthlyRequests: 500, amountCents: 0, currency: "usd" },
  pro: { name: "Pro", monthlyRequests: 10_000, amountCents: 1_900, currency: "usd" },
  team: { name: "Team", monthlyRequests: 50_000, amountCents: 7_900, currency: "usd" },
} as const;

export type PlanKey = keyof typeof PLANS;

const PLAN_RANK: Record<PlanKey, number> = { free: 0, pro: 1, team: 2 };

export const BILLING_SQL = {
  planForCompany: "SELECT plan_key FROM billing_accounts WHERE org_id = $1",
  planForCompanyDuringWork: "SELECT plan_key FROM billing_accounts WHERE org_id = $1 FOR SHARE",
} as const;

export function isPlanKey(value: unknown): value is PlanKey {
  return typeof value === "string" && Object.hasOwn(PLANS, value);
}

export function planCovers(current: PlanKey, required: PlanKey): boolean {
  return PLAN_RANK[current] >= PLAN_RANK[required];
}

export function usagePeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function periodEndsAt(period: string): string {
  const [yearText, monthText] = period.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error("Usage period must be YYYY-MM.");
  return new Date(Date.UTC(year, month, 1)).toISOString();
}

/** No billing row means the explicitly defined Free plan. */
export async function planForCompany(tx: Pick<Tx, "rows">, orgId: string): Promise<PlanKey> {
  const rows = await tx.rows<{ plan_key: string }>(BILLING_SQL.planForCompany, [orgId]);
  const plan = rows[0]?.plan_key ?? "free";
  if (!isPlanKey(plan)) throw new Error(`Company ${orgId} has an unknown billing plan.`);
  return plan;
}

/** Locks the current plan row while a background step performs its work. */
export async function planForCompanyDuringWork(tx: Pick<Tx, "rows">, orgId: string): Promise<PlanKey> {
  const rows = await tx.rows<{ plan_key: string }>(BILLING_SQL.planForCompanyDuringWork, [orgId]);
  const plan = rows[0]?.plan_key ?? "free";
  if (!isPlanKey(plan)) throw new Error(`Company ${orgId} has an unknown billing plan.`);
  return plan;
}
