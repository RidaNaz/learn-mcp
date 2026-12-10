import { z } from "zod";

export type PaidPlanKey = "pro" | "team";

export interface StripeCheckoutRequest {
  priceId: string;
  customerId: string | null;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}

export interface StripeCheckoutSession {
  id: string;
  url: string;
}

export interface StripeGateway {
  createCheckoutSession(input: StripeCheckoutRequest): Promise<StripeCheckoutSession>;
  createPortalSession(input: { customerId: string; returnUrl: string }): Promise<StripeCheckoutSession>;
  expireCheckoutSession(sessionId: string): Promise<void>;
}

const checkoutSessionSchema = z.object({
  id: z.string().regex(/^cs_[A-Za-z0-9_]+$/),
  url: z.string().url(),
});
const portalSessionSchema = z.object({
  id: z.string().regex(/^bps_[A-Za-z0-9_]+$/),
  url: z.string().url(),
});

function isCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "checkout.stripe.com";
  } catch {
    return false;
  }
}

function isBillingPortalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "billing.stripe.com";
  } catch {
    return false;
  }
}

function errorText(status: number, requestId: string | null): string {
  return `Stripe API request failed with HTTP ${status}${requestId ? ` (request ${requestId})` : ""}.`;
}

export function stripeGateway(secretKey: string, fetcher: typeof fetch = fetch): StripeGateway {
  const request = async (path: string, init: RequestInit): Promise<Response> => {
    if (!secretKey.startsWith("sk_test_")) {
      throw new Error("Stripe test-mode secret is missing or is not a test key.");
    }
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${secretKey}`);
    return fetcher(`https://api.stripe.com/v1/${path}`, {
      ...init,
      headers,
    });
  };

  return {
    async createCheckoutSession(input) {
      if (!/^price_[A-Za-z0-9_]+$/.test(input.priceId)) {
        throw new Error("The Stripe price ID for this plan is not configured.");
      }
      if (input.customerId !== null && !/^cus_[A-Za-z0-9_]+$/.test(input.customerId)) {
        throw new Error("The company's Stripe customer ID is invalid.");
      }

      const body = new URLSearchParams({
        mode: "subscription",
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        "line_items[0][price]": input.priceId,
        "line_items[0][quantity]": "1",
      });
      if (input.customerId) body.set("customer", input.customerId);

      const response = await request("checkout/sessions", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": input.idempotencyKey,
        },
        body,
      });
      const raw = await response.text();
      if (!response.ok) throw new Error(errorText(response.status, response.headers.get("request-id")));

      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new Error("Stripe returned an invalid Checkout response.");
      }
      const parsed = checkoutSessionSchema.safeParse(payload);
      if (!parsed.success || !isCheckoutUrl(parsed.data.url)) {
        throw new Error("Stripe returned an invalid Checkout session.");
      }
      return parsed.data;
    },

    async createPortalSession(input) {
      if (!/^cus_[A-Za-z0-9_]+$/.test(input.customerId)) {
        throw new Error("The company's Stripe customer ID is invalid.");
      }
      const body = new URLSearchParams({
        customer: input.customerId,
        return_url: input.returnUrl,
      });
      const response = await request("billing_portal/sessions", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      const raw = await response.text();
      if (!response.ok) throw new Error(errorText(response.status, response.headers.get("request-id")));

      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new Error("Stripe returned an invalid billing portal response.");
      }
      const parsed = portalSessionSchema.safeParse(payload);
      if (!parsed.success || !isBillingPortalUrl(parsed.data.url)) {
        throw new Error("Stripe returned an invalid billing portal session.");
      }
      return parsed.data;
    },

    async expireCheckoutSession(sessionId) {
      if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) throw new Error("Stripe Checkout session ID is invalid.");
      const response = await request(`checkout/sessions/${encodeURIComponent(sessionId)}/expire`, {
        method: "POST",
      });
      if (!response.ok) throw new Error(errorText(response.status, response.headers.get("request-id")));
    },
  };
}
