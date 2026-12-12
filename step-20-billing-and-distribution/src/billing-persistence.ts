import type { Tx } from "./db";
import { isPlanKey, type PlanKey } from "./billing";

export type StripeLookupKind = "checkout_session" | "customer";

export interface CheckoutIntent {
  stripeSessionId: string;
  orgId: string;
  plan: Exclude<PlanKey, "free">;
}

export interface CompanyBillingAccount {
  plan: PlanKey;
  customerId: string | null;
  subscriptionId: string | null;
}

export interface StripePlanChange {
  eventId: string;
  eventCreated: number;
  eventType: string;
  orgId: string;
  plan: PlanKey;
  customerId: string | null;
  subscriptionId: string | null;
  periodEndsAt: string | null;
}

export type StripeEventApplyResult = "applied" | "duplicate" | "stale";

export const BILLING_PERSISTENCE_SQL = {
  rememberCheckoutIntent: `INSERT INTO billing_checkout_sessions (org_id, stripe_session_id, plan_key)
    VALUES ($1, $2, $3)
    ON CONFLICT (stripe_session_id) DO NOTHING
    RETURNING stripe_session_id`,
  existingCheckoutIntent: "SELECT plan_key FROM billing_checkout_sessions WHERE org_id = $1 AND stripe_session_id = $2",
  checkoutPlanForSession: "SELECT plan_key FROM billing_checkout_sessions WHERE org_id = $1 AND stripe_session_id = $2",
  stripeCompanyForIdentifier: "SELECT public.resolve_stripe_company($1, $2) AS org_id",
  rememberStripeCustomer: `INSERT INTO billing_stripe_customers (org_id, stripe_customer_id)
    VALUES ($1, $2)
    ON CONFLICT (stripe_customer_id) DO NOTHING
    RETURNING stripe_customer_id`,
  existingStripeCustomer: "SELECT stripe_customer_id FROM billing_stripe_customers WHERE org_id = $1 AND stripe_customer_id = $2",
  billingAccountForCompany: "SELECT plan_key, stripe_customer_id, stripe_subscription_id FROM billing_accounts WHERE org_id = $1",
  recordStripeWebhookEvent: `INSERT INTO billing_webhook_events (org_id, event_id, event_created, event_type)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING event_id`,
  applyStripePlanChange: `INSERT INTO billing_accounts
      (org_id, plan_key, stripe_customer_id, stripe_subscription_id, period_ends_at, last_event_created)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (org_id) DO UPDATE SET
      plan_key = EXCLUDED.plan_key,
      stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, billing_accounts.stripe_customer_id),
      stripe_subscription_id = EXCLUDED.stripe_subscription_id,
      period_ends_at = EXCLUDED.period_ends_at,
      last_event_created = EXCLUDED.last_event_created,
      updated_at = clock_timestamp()
    WHERE billing_accounts.last_event_created <= EXCLUDED.last_event_created
    RETURNING org_id`,
} as const;

export async function rememberCheckoutIntent(tx: Pick<Tx, "rows">, intent: CheckoutIntent): Promise<void> {
  const inserted = await tx.rows<{ stripe_session_id: string }>(
    BILLING_PERSISTENCE_SQL.rememberCheckoutIntent,
    [intent.orgId, intent.stripeSessionId, intent.plan],
  );
  if (inserted.length) return;

  const existing = await tx.rows<{ plan_key: string }>(
    BILLING_PERSISTENCE_SQL.existingCheckoutIntent,
    [intent.orgId, intent.stripeSessionId],
  );
  if (existing[0]?.plan_key !== intent.plan) {
    throw new Error("Stripe Checkout session ID is already registered to another intent.");
  }
}

export async function checkoutPlanForSession(
  tx: Pick<Tx, "rows">,
  orgId: string,
  sessionId: string,
): Promise<Exclude<PlanKey, "free"> | null> {
  const rows = await tx.rows<{ plan_key: string }>(
    BILLING_PERSISTENCE_SQL.checkoutPlanForSession,
    [orgId, sessionId],
  );
  const plan = rows[0]?.plan_key;
  return plan === "pro" || plan === "team" ? plan : null;
}

export async function stripeCompanyForIdentifier(
  tx: Pick<Tx, "rows">,
  kind: StripeLookupKind,
  id: string,
): Promise<string | null> {
  const rows = await tx.rows<{ org_id: string | null }>(
    BILLING_PERSISTENCE_SQL.stripeCompanyForIdentifier,
    [kind, id],
  );
  return typeof rows[0]?.org_id === "string" ? rows[0].org_id : null;
}

export async function rememberStripeCustomer(
  tx: Pick<Tx, "rows">,
  orgId: string,
  customerId: string,
): Promise<void> {
  const inserted = await tx.rows<{ stripe_customer_id: string }>(
    BILLING_PERSISTENCE_SQL.rememberStripeCustomer,
    [orgId, customerId],
  );
  if (inserted.length) return;

  const existing = await tx.rows<{ stripe_customer_id: string }>(
    BILLING_PERSISTENCE_SQL.existingStripeCustomer,
    [orgId, customerId],
  );
  if (!existing.length) throw new Error("Stripe customer is already registered to another company.");
}

export async function billingAccountForCompany(
  tx: Pick<Tx, "rows">,
  orgId: string,
): Promise<CompanyBillingAccount> {
  const rows = await tx.rows<{ plan_key: string; stripe_customer_id: string | null; stripe_subscription_id: string | null }>(
    BILLING_PERSISTENCE_SQL.billingAccountForCompany,
    [orgId],
  );
  const row = rows[0];
  if (!row) return { plan: "free", customerId: null, subscriptionId: null };
  if (!isPlanKey(row.plan_key)) throw new Error(`Company ${orgId} has an unknown billing plan.`);
  return {
    plan: row.plan_key,
    customerId: typeof row.stripe_customer_id === "string" ? row.stripe_customer_id : null,
    subscriptionId: typeof row.stripe_subscription_id === "string" ? row.stripe_subscription_id : null,
  };
}

export async function applyStripePlanChange(
  tx: Pick<Tx, "rows">,
  change: StripePlanChange,
): Promise<StripeEventApplyResult> {
  const received = await tx.rows<{ event_id: string }>(
    BILLING_PERSISTENCE_SQL.recordStripeWebhookEvent,
    [change.orgId, change.eventId, change.eventCreated, change.eventType],
  );
  if (!received.length) return "duplicate";

  const applied = await tx.rows<{ org_id: string }>(
    BILLING_PERSISTENCE_SQL.applyStripePlanChange,
    [
      change.orgId,
      change.plan,
      change.customerId,
      change.subscriptionId,
      change.periodEndsAt,
      change.eventCreated,
    ],
  );
  return applied.length ? "applied" : "stale";
}
