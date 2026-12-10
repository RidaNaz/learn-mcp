import { describe, expect, it } from "vitest";
import type { SalesDb, Tx } from "../src/db";
import type { Tier } from "../src/tenant";
import { handleStripeWebhook } from "../src/billing-webhook";

const secret = "whsec_test_webhook_secret";

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function signedRequest(body: string, method = "POST", now = 1_800_000_000_000): Promise<Request> {
  const timestamp = Math.floor(now / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  ));
  return new Request("https://stockroom.example/stripe/webhook", {
    method,
    headers: { "stripe-signature": `t=${timestamp},v1=${bytesToHex(signature)}` },
    body: method === "GET" ? undefined : body,
  });
}

function salesDbFor(
  handleRows: (tenantOrgId: string, query: string, params: readonly unknown[]) => object[],
): SalesDb {
  return {
    forTenant: async (tenant, work) => work({
      rows: async <T extends object>(query: string, params: readonly unknown[] = []) =>
        handleRows(tenant.orgId, query, params) as T[],
    } as unknown as Tx),
  };
}

function dependencies(now = 1_800_000_000_000) {
  const registry: SalesDb = {
    forTenant: async (_tenant, work) => work({
      rows: async <T extends object>() => [] as T[],
    } as unknown as Tx),
  };
  return {
    secret,
    registry,
    authDb: {} as D1Database,
    databaseFor: () => {
      throw new Error("Unexpected company database lookup.");
    },
    prices: { pro: "price_test_pro", team: "price_test_team" },
    now: () => now,
  };
}

describe("Stripe webhook request boundary", () => {
  it("rejects non-POST requests", async () => {
    const response = await handleStripeWebhook(
      new Request("https://stockroom.example/stripe/webhook", { method: "GET" }),
      dependencies(),
    );
    expect(response.status).toBe(405);
  });

  it("rejects a bad signature before parsing or touching billing storage", async () => {
    const response = await handleStripeWebhook(
      new Request("https://stockroom.example/stripe/webhook", {
        method: "POST",
        headers: { "stripe-signature": "t=1800000000,v1=00" },
        body: "{}",
      }),
      dependencies(),
    );
    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toContain("Invalid Stripe signature");
  });

  it("returns a retryable success for signed, unsupported Stripe events without resolving a tenant", async () => {
    const now = 1_800_000_000_000;
    const body = JSON.stringify({
      id: "evt_test_ignored",
      type: "invoice.paid",
      created: Math.floor(now / 1000),
      data: { object: { id: "in_test_invoice" } },
    });
    const response = await handleStripeWebhook(await signedRequest(body, "POST", now), dependencies(now));
    expect(response.status).toBe(200);
  });

  it("rejects signed but malformed JSON", async () => {
    const now = 1_800_000_000_000;
    const response = await handleStripeWebhook(await signedRequest("{", "POST", now), dependencies(now));
    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toContain("not valid JSON");
  });

  it("rejects an oversized body before signature verification", async () => {
    const response = await handleStripeWebhook(
      new Request("https://stockroom.example/stripe/webhook", {
        method: "POST",
        headers: { "content-length": String(256 * 1024 + 1) },
        body: "{}",
      }),
      dependencies(),
    );
    expect(response.status).toBe(413);
  });

  it("uses the registered Checkout session company, deduplicates events, and ignores stale cancellation", async () => {
    const now = 1_800_000_000_000;
    const sessionId = "cs_test_registered";
    const customerId = "cus_test_registered";
    const seenEvents = new Set<string>();
    let activePlan = "free";
    let lastEventCreated = 0;
    let appliedChanges = 0;
    const routedCompanies: string[] = [];
    const databaseRoutes: string[] = [];
    const registeredCompanies = new Map([
      [`checkout_session:${sessionId}`, "org-company-a"],
    ]);

    const registry = salesDbFor((_tenantOrgId, query, params) => {
      if (query.includes("resolve_stripe_company")) {
        const orgId = registeredCompanies.get(`${String(params[0])}:${String(params[1])}`);
        return orgId ? [{ org_id: orgId }] : [];
      }
      if (query.includes("SELECT plan_key FROM billing_checkout_sessions")) {
        return params[0] === "org-company-a" && params[1] === sessionId ? [{ plan_key: "pro" }] : [];
      }
      if (query.includes("INSERT INTO billing_stripe_customers")) {
        registeredCompanies.set(`customer:${customerId}`, String(params[0]));
        return [{ stripe_customer_id: customerId }];
      }
      return [];
    });
    const companySales = salesDbFor((tenantOrgId, query, params) => {
      if (query.includes("INSERT INTO billing_webhook_events")) {
        routedCompanies.push(tenantOrgId);
        const eventId = String(params[1]);
        if (seenEvents.has(eventId)) return [];
        seenEvents.add(eventId);
        return [{ event_id: eventId }];
      }
      if (query.includes("INSERT INTO billing_accounts")) {
        const created = Number(params[5]);
        if (lastEventCreated > created) return [];
        lastEventCreated = created;
        activePlan = String(params[1]);
        appliedChanges++;
        return [{ org_id: String(params[0]) }];
      }
      return [];
    });
    const authLookups: string[] = [];
    const authDb = {
      prepare: () => ({
        bind: (...params: unknown[]) => {
          authLookups.push(String(params[0]));
          return {
          first: async <T extends object>() => ({ tier: "shared", databaseBinding: "HYPERDRIVE" }) as T,
          };
        },
      }),
    } as unknown as D1Database;
    const deps = {
      secret,
      registry,
      authDb,
      databaseFor: (company: { tier: Tier; databaseBinding: string }) => {
        databaseRoutes.push(`${company.tier}:${company.databaseBinding}`);
        return companySales;
      },
      prices: { pro: "price_test_pro", team: "price_test_team" },
      now: () => now,
    };

    const checkout = (id: string, created: number, type = "checkout.session.completed", object: Record<string, unknown> = {
      id: sessionId,
      mode: "subscription",
      payment_status: "paid",
      customer: customerId,
      subscription: "sub_test_registered",
      metadata: { orgId: "org-company-b" },
    }) => JSON.stringify({
      id,
      type,
      created,
      data: { object },
    });

    const first = await handleStripeWebhook(
      await signedRequest(checkout("evt_test_checkout", 1_800_000_000), "POST", now),
      deps,
    );
    expect(first.status).toBe(200);
    expect(activePlan).toBe("pro");
    expect(appliedChanges).toBe(1);

    const duplicate = await handleStripeWebhook(
      await signedRequest(checkout("evt_test_checkout", 1_800_000_000), "POST", now),
      deps,
    );
    expect(duplicate.status).toBe(200);
    expect(appliedChanges).toBe(1);

    const staleCancellation = await handleStripeWebhook(
      await signedRequest(checkout("evt_test_old_cancel", 1_799_999_999, "customer.subscription.deleted", {
        id: "sub_test_registered",
        customer: customerId,
        status: "canceled",
      }), "POST", now),
      deps,
    );
    expect(staleCancellation.status).toBe(200);
    expect(activePlan).toBe("pro");
    expect(appliedChanges).toBe(1);
    const cancellation = await handleStripeWebhook(
    await signedRequest(checkout("evt_test_cancel", 1_800_000_001, "customer.subscription.deleted", {
      id: "sub_test_registered",
      customer: customerId,
      status: "canceled",
    }), "POST", now),
    deps,
    );
    expect(cancellation.status).toBe(200);
    expect(activePlan).toBe("free");
    expect(appliedChanges).toBe(2);
    expect(routedCompanies).toEqual(Array(4).fill("org-company-a"));
    expect(databaseRoutes).toEqual(Array(4).fill("shared:HYPERDRIVE"));
    expect(authLookups).toEqual(Array(4).fill("org-company-a"));
  });
});
