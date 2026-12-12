import { z } from "zod";
import type { SalesDb } from "./db";
import { applyStripePlanChange, checkoutPlanForSession, rememberStripeCustomer, stripeCompanyForIdentifier } from "./billing-persistence";
import { type PlanKey } from "./billing";
import { companyDatabase, type TenantContext } from "./tenant";
import { verifyStripeSignature } from "./stripe-signature";
import type { Tier } from "./tenant";
import { logEvent, errorSummary } from "./log";

const MAX_WEBHOOK_BYTES = 256 * 1024;
const SERVICE_ORG_ID = "system:stripe-webhook";
const stripeIdSchema = z.string().min(1).max(255);
const stripeReferenceSchema = z.union([
  stripeIdSchema,
  z.object({ id: stripeIdSchema }).passthrough(),
  z.null(),
]).optional();

const eventSchema = z.object({
  id: stripeIdSchema,
  type: z.string().min(1).max(128),
  created: z.number().int().nonnegative(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }).passthrough(),
}).passthrough();

const checkoutSessionSchema = z.object({
  id: stripeIdSchema,
  mode: z.string(),
  payment_status: z.string(),
  customer: stripeReferenceSchema,
  subscription: stripeReferenceSchema,
}).passthrough();

const subscriptionSchema = z.object({
  id: stripeIdSchema,
  customer: stripeReferenceSchema,
  status: z.string(),
  current_period_end: z.number().int().nonnegative().optional(),
  items: z.object({
    data: z.array(z.object({
      price: z.object({ id: stripeIdSchema }).passthrough(),
    }).passthrough()).optional(),
  }).passthrough().optional(),
}).passthrough();

export interface StripeWebhookDeps {
  secret: string;
  registry: SalesDb;
  authDb: D1Database;
  databaseFor: (company: { tier: Tier; databaseBinding: string }) => SalesDb;
  prices: Record<Exclude<PlanKey, "free">, string>;
  now?: () => number;
}

class PayloadTooLarge extends Error {}

async function readRawBody(request: Request): Promise<string> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BYTES) throw new PayloadTooLarge();

  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_WEBHOOK_BYTES) {
        await reader.cancel();
        throw new PayloadTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body);
  } catch {
    throw new SyntaxError("Webhook body is not valid UTF-8.");
  }
}

function response(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function referenceId(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && "id" in value && typeof value.id === "string") return value.id;
  return null;
}

function periodEnd(value: number | undefined): string | null {
  if (value === undefined || value > 8_640_000_000_000) return null;
  return new Date(value * 1000).toISOString();
}

function paidPricePlan(priceId: string, prices: StripeWebhookDeps["prices"]): Exclude<PlanKey, "free"> | null {
  if (priceId === prices.pro) return "pro";
  if (priceId === prices.team) return "team";
  return null;
}

async function resolveCompany(
  registry: SalesDb,
  kind: "checkout_session" | "customer",
  id: string,
  requestId: string,
): Promise<string | null> {
  return registry.forTenant(
    { orgId: SERVICE_ORG_ID, requestId },
    (tx) => stripeCompanyForIdentifier(tx, kind, id),
    { readOnly: true },
  );
}

export async function handleStripeWebhook(request: Request, deps: StripeWebhookDeps): Promise<Response> {
  if (request.method !== "POST") return response(405, "Method not allowed.");
  if (!deps.secret.startsWith("whsec_")) {
    logEvent({ event: "stripe_webhook_unconfigured" }, "error");
    return response(503, "Stripe webhook is not configured.");
  }

  let rawBody: string;
  try {
    rawBody = await readRawBody(request);
  } catch (error) {
    if (error instanceof PayloadTooLarge) return response(413, "Webhook payload is too large.");
    return response(400, "Webhook payload must be valid UTF-8.");
  }
  const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
  const signature = request.headers.get("stripe-signature");
  if (!(await verifyStripeSignature(rawBody, signature, deps.secret, (deps.now ?? Date.now)()))) {
    logEvent({ event: "stripe_webhook_rejected", requestId, reason: "invalid_signature" });
    return response(400, "Invalid Stripe signature.");
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return response(400, "Webhook payload is not valid JSON.");
  }
  const parsedEvent = eventSchema.safeParse(json);
  if (!parsedEvent.success) return response(400, "Webhook event has an invalid shape.");
  const event = parsedEvent.data;
  const object = event.data.object;

  if (
    event.type !== "checkout.session.completed" &&
    event.type !== "checkout.session.async_payment_succeeded" &&
    event.type !== "customer.subscription.updated" &&
    event.type !== "customer.subscription.deleted"
  ) {
    logEvent({ event: "stripe_webhook_ignored", requestId, stripeEventId: event.id, stripeEventType: event.type });
    return response(200, "Event received.");
  }

  try {
    let orgId: string | null;
    let plan: PlanKey;
    let customerId: string | null;
    let subscriptionId: string | null;
    let endsAt: string | null;

    if (event.type.startsWith("checkout.session.")) {
      const sessionResult = checkoutSessionSchema.safeParse(object);
      if (!sessionResult.success || sessionResult.data.mode !== "subscription") {
        logEvent({ event: "stripe_webhook_ignored", requestId, stripeEventId: event.id, reason: "not_a_subscription_checkout" });
        return response(200, "Event received.");
      }
      const session = sessionResult.data;
      const sessionCustomerId = referenceId(session.customer);
      const sessionSubscriptionId = referenceId(session.subscription);
      if (!sessionCustomerId || !sessionSubscriptionId) {
        logEvent({ event: "stripe_webhook_invalid", requestId, stripeEventId: event.id, reason: "missing_customer_or_subscription" }, "error");
        return response(400, "Subscription Checkout event is missing required identifiers.");
      }
      orgId = await resolveCompany(deps.registry, "checkout_session", session.id, requestId);
      if (!orgId) {
        logEvent({ event: "stripe_webhook_unmatched", requestId, stripeEventId: event.id, reason: "checkout_session_not_registered" }, "error");
        return response(500, "Checkout session is not registered yet; Stripe may retry this event.");
      }
      const companyId = orgId;
      const intentPlan = await deps.registry.forTenant(
        { orgId: companyId, requestId },
        (tx) => checkoutPlanForSession(tx, companyId, session.id),
        { readOnly: true },
      );
      if (!intentPlan) {
        logEvent({ event: "stripe_webhook_unmatched", requestId, stripeEventId: event.id, reason: "checkout_intent_missing" }, "error");
        return response(500, "Checkout intent could not be found; Stripe may retry this event.");
      }
      if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
        logEvent({ event: "stripe_webhook_ignored", requestId, stripeEventId: event.id, reason: "payment_not_complete" });
        return response(200, "Event received.");
      }

      await deps.registry.forTenant(
        { orgId: companyId, requestId },
        (tx) => rememberStripeCustomer(tx, companyId, sessionCustomerId),
      );
      plan = intentPlan;
      customerId = sessionCustomerId;
      subscriptionId = sessionSubscriptionId;
      endsAt = null;
    } else {
      const subscriptionResult = subscriptionSchema.safeParse(object);
      if (!subscriptionResult.success) {
        logEvent({ event: "stripe_webhook_invalid", requestId, stripeEventId: event.id, reason: "invalid_subscription" }, "error");
        return response(400, "Subscription event has an invalid shape.");
      }
      const subscription = subscriptionResult.data;
      customerId = referenceId(subscription.customer);
      if (!customerId) {
        logEvent({ event: "stripe_webhook_invalid", requestId, stripeEventId: event.id, reason: "missing_customer" }, "error");
        return response(400, "Subscription event is missing its customer.");
      }
      orgId = await resolveCompany(deps.registry, "customer", customerId, requestId);
      if (!orgId) {
        logEvent({ event: "stripe_webhook_unmatched", requestId, stripeEventId: event.id, reason: "customer_not_registered" });
        return response(500, "Customer is not registered yet; Stripe may retry this event.");
      }

      subscriptionId = event.type === "customer.subscription.deleted" ? null : subscription.id;
      endsAt = periodEnd(subscription.current_period_end);
      if (event.type === "customer.subscription.deleted" || subscription.status === "canceled") {
        plan = "free";
      } else if (subscription.status === "active" || subscription.status === "trialing") {
        const priceId = subscription.items?.data?.[0]?.price.id;
        const nextPlan = priceId ? paidPricePlan(priceId, deps.prices) : null;
        if (!nextPlan) {
          logEvent({ event: "stripe_webhook_unmapped_price", requestId, stripeEventId: event.id }, "error");
          return response(500, "Subscription price is not mapped to a plan; Stripe may retry this event.");
        }
        plan = nextPlan;
      } else {
        logEvent({ event: "stripe_webhook_ignored", requestId, stripeEventId: event.id, reason: "subscription_not_active" });
        return response(200, "Event received.");
      }
    }

    const company = await companyDatabase(deps.authDb, orgId);
    if (!company) {
      logEvent({ event: "stripe_webhook_unmatched", requestId, stripeEventId: event.id, orgId, reason: "company_database_not_configured" }, "error");
      return response(500, "Company database is unavailable; Stripe may retry this event.");
    }
    const companySales = deps.databaseFor(company);
    const tenant: Pick<TenantContext, "orgId" | "requestId"> = { orgId, requestId };
    const outcome = await companySales.forTenant(
      tenant,
      (tx) => applyStripePlanChange(tx, {
        eventId: event.id,
        eventCreated: event.created,
        eventType: event.type,
        orgId,
        plan,
        customerId,
        subscriptionId,
        periodEndsAt: endsAt,
      }),
    );
    logEvent({
      event: `stripe_webhook_${outcome}`,
      requestId,
      orgId,
      stripeEventId: event.id,
      stripeEventType: event.type,
      plan,
    });
    return response(200, "Event received.");
  } catch (error) {
    logEvent({ event: "stripe_webhook_failed", requestId, message: errorSummary(error) }, "error");
    return response(500, "Billing update failed; Stripe may retry this event.");
  }
}
