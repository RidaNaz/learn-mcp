import { describe, expect, it } from "vitest";
import { stripeGateway } from "../src/stripe";

describe("Stripe test-mode gateway", () => {
  it("creates subscription Checkout sessions with an idempotency key and validated hosted URL", async () => {
    let requestUrl = "";
    let request: RequestInit | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      requestUrl = String(input);
      request = init;
      return Response.json({
        id: "cs_test_checkout",
        url: "https://checkout.stripe.com/c/pay/cs_test_checkout",
      });
    };

    const session = await stripeGateway("sk_test_example", fetcher).createCheckoutSession({
      priceId: "price_test_pro",
      customerId: null,
      successUrl: "https://stockroom.example/billing/return",
      cancelUrl: "https://stockroom.example/billing/return?cancelled=1",
      idempotencyKey: "billing-org-a-pro",
    });

    expect(session.id).toBe("cs_test_checkout");
    expect(requestUrl).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(new Headers(request?.headers).get("authorization")).toBe("Bearer sk_test_example");
    expect(new Headers(request?.headers).get("idempotency-key")).toBe("billing-org-a-pro");
    const body = new URLSearchParams(String(request?.body));
    expect(body.get("mode")).toBe("subscription");
    expect(body.get("line_items[0][price]")).toBe("price_test_pro");
    expect(body.get("metadata[orgId]")).toBeNull();
  });

  it("refuses live keys before making a network request", async () => {
    let called = false;
    const fetcher: typeof fetch = async () => {
      called = true;
      return Response.json({});
    };

    await expect(stripeGateway("sk_live_not_allowed", fetcher).createCheckoutSession({
      priceId: "price_test_pro",
      customerId: null,
      successUrl: "https://stockroom.example/billing/return",
      cancelUrl: "https://stockroom.example/billing/return",
      idempotencyKey: "billing-org-a-pro",
    })).rejects.toThrow("not a test key");
    expect(called).toBe(false);
  });

  it("rejects a Checkout URL outside Stripe's hosted domain", async () => {
    const fetcher: typeof fetch = async () => Response.json({
      id: "cs_test_checkout",
      url: "https://attacker.example/checkout",
    });

    await expect(stripeGateway("sk_test_example", fetcher).createCheckoutSession({
      priceId: "price_test_pro",
      customerId: null,
      successUrl: "https://stockroom.example/billing/return",
      cancelUrl: "https://stockroom.example/billing/return",
      idempotencyKey: "billing-org-a-pro",
    })).rejects.toThrow("invalid Checkout session");
  });

  it("creates Billing Portal sessions for validated customer IDs and URLs", async () => {
    let requestUrl = "";
    const fetcher: typeof fetch = async (input) => {
      requestUrl = String(input);
      return Response.json({
        id: "bps_test_portal",
        url: "https://billing.stripe.com/p/session/bps_test_portal",
      });
    };

    const session = await stripeGateway("sk_test_example", fetcher).createPortalSession({
      customerId: "cus_test_customer",
      returnUrl: "https://stockroom.example/billing/return",
    });
    expect(session.id).toBe("bps_test_portal");
    expect(requestUrl).toBe("https://api.stripe.com/v1/billing_portal/sessions");

    await expect(stripeGateway("sk_test_example", fetcher).createPortalSession({
      customerId: "not-a-customer",
      returnUrl: "https://stockroom.example/billing/return",
    })).rejects.toThrow("customer ID is invalid");
  });
});
