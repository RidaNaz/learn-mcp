import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { isPlanKey, periodEndsAt, planForCompany, PLANS, usagePeriod } from "../src/billing";
import { billingUsageFor } from "../src/billing-usage";
import type { SalesDb, Tx } from "../src/db";
import { buildServer } from "../src/server";
import { cursorSealer } from "../src/cursor";
import { testEmbedder } from "../src/embed";
import type { MemberDirectory } from "../src/members";
import { urlElicitationParams } from "../src/confirm";

describe("billing plans and periods", () => {
  it("uses the approved demonstration prices and monthly request quotas", () => {
    expect(PLANS).toEqual({
      free: { name: "Free", monthlyRequests: 500, amountCents: 0, currency: "usd" },
      pro: { name: "Pro", monthlyRequests: 10_000, amountCents: 1_900, currency: "usd" },
      team: { name: "Team", monthlyRequests: 50_000, amountCents: 7_900, currency: "usd" },
    });
  });

  it("uses UTC months and returns the first instant of the next month", () => {
    expect(usagePeriod(new Date("2026-12-31T23:59:59-05:00"))).toBe("2027-01");
    expect(periodEndsAt("2026-12")).toBe("2027-01-01T00:00:00.000Z");
  });

  it("defaults a company with no billing row to Free and validates plan identifiers", async () => {
    const noPlan: Pick<Tx, "rows"> = {
      rows: async <T extends object>() => [] as T[],
    };
    expect(await planForCompany(noPlan, "org-a")).toBe("free");
    expect(isPlanKey("enterprise")).toBe(false);
  });
});

describe("company monthly usage reservations", () => {
  it("serializes concurrent admissions at the limit and isolates companies", async () => {
    const period = "2026-12";
    const first = billingUsageFor(env.BILLING_USAGE, { orgId: `billing-${crypto.randomUUID()}`, userId: "user-a" });
    const other = billingUsageFor(env.BILLING_USAGE, { orgId: `billing-${crypto.randomUUID()}`, userId: "user-a" });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => first.reserve(period, 7)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
    expect(results.filter((r) => !r.allowed)).toHaveLength(13);
    await expect(first.get(period, 7)).resolves.toMatchObject({ used: 7, remaining: 0 });
    await expect(other.get(period, 7)).resolves.toMatchObject({ used: 0, remaining: 7 });
  });

  it("refuses requests over the limit and resets usage in a new month", async () => {
    const stub = billingUsageFor(env.BILLING_USAGE, { orgId: `billing-${crypto.randomUUID()}`, userId: "user-a" });
    const december = "2026-12";
    await expect(stub.reserve(december, 2)).resolves.toMatchObject({ allowed: true, used: 1 });
    await expect(stub.reserve(december, 2)).resolves.toMatchObject({ allowed: true, used: 2 });
    await expect(stub.reserve(december, 2)).resolves.toMatchObject({ allowed: false, used: 2 });
    await expect(stub.reserve("2027-01", 2)).resolves.toMatchObject({ allowed: true, used: 1 });
  });
});

describe("get_my_plan", () => {
  async function serverFor(orgId: string, chatgptDirectoryMode = false) {
    const reportInserts: string[] = [];
    const tenant = { userId: "billing-user", orgId, role: "admin" as const, tier: "shared" as const, databaseBinding: "HYPERDRIVE", requestId: crypto.randomUUID() };
    const sales: SalesDb = {
      forTenant: async (_context, work) => work({
        rows: async <T extends object>(query: string) => {
          if (query.startsWith("INSERT INTO sales_reports")) reportInserts.push(query);
          return [] as T[];
        },
      } as never),
    };
    const server = buildServer({
      sales,
      db: env.DB,
      tenant,
      cursors: await cursorSealer("billing-test-key"),
      members: {} as MemberDirectory,
      settingsCache: env.SETTINGS_CACHE,
      embedder: testEmbedder,
      userState: env.USER_STATE.getByName(`org:${orgId}:user:${tenant.userId}`),
      billingUsage: billingUsageFor(env.BILLING_USAGE, tenant),
      billingRegistry: sales,
      stripe: {
        createCheckoutSession: async () => ({ id: "cs_test_checkout", url: "https://checkout.stripe.com/c/pay/cs_test_checkout" }),
        createPortalSession: async () => ({ id: "bps_test_portal", url: "https://billing.stripe.com/p/session/bps_test_portal" }),
        expireCheckoutSession: async () => {},
      },
      stripePrices: { pro: "price_test_pro", team: "price_test_team" },
      publicUrl: "https://example.test",
      chatgptDirectoryMode,
      imports: env.ORDER_IMPORTS,
      reports: env.SALES_REPORT,
      events: env.EVENTS,
      eventHub: env.EVENT_HUB.getByName(`org:${orgId}`),
      confirmKey: env.CONFIRM_STATE_KEY,
      readLimit: env.READ_LIMIT,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "billing-test", version: "1.0.0" });
    await client.connect(clientTransport);
    return { client, server, reportInserts };
  }

  it("reports the company's plan without reserving a product request", async () => {
    const orgId = `billing-${crypto.randomUUID()}`;
    const { client, server } = await serverFor(orgId);

    try {
      const result = await client.callTool({ name: "get_my_plan", arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        plan: "free",
        plan_name: "Free",
        monthly_limit: 500,
        used: 0,
        remaining: 500,
      });
      expect((result.content[0] as { text: string }).text).toContain("Free plan");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("hides subscription sales and plan details in ChatGPT directory mode but retains usage limits", async () => {
    const orgId = `billing-directory-${crypto.randomUUID()}`;
    const { client, server } = await serverFor(orgId, true);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).not.toContain("upgrade_plan");
      expect(tools.map((tool) => tool.name)).not.toContain("get_my_plan");
      expect(tools.map((tool) => tool.name)).toContain("get_monthly_usage");

      const result = await client.callTool({ name: "get_monthly_usage", arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        title: expect.stringContaining("Monthly usage"),
        cards: [
          { label: "Requests used", value: 0 },
          { label: "Monthly allowance", value: 500 },
        ],
      });
      expect(result.structuredContent).not.toHaveProperty("plan");
      expect(result.structuredContent).not.toHaveProperty("plan_name");
      const text = (result.content[0] as { text: string }).text;
      expect(text).toContain("500 monthly requests");
      expect(text).not.toContain("Free");
      expect(text).not.toContain("Stripe");

      const usage = billingUsageFor(env.BILLING_USAGE, { orgId, userId: "billing-user" });
      const currentPeriod = (result.structuredContent as { title: string }).title.split(" · ")[1]!;
      const reservations = await Promise.all(
        Array.from({ length: 500 }, () => usage.reserve(currentPeriod, 500)),
      );
      expect(reservations.every((reservation) => reservation.allowed)).toBe(true);
      const limited = await client.callTool({ name: "get_dashboard_overview", arguments: {} });
      expect(limited.isError).toBe(true);
      const limitMessage = (limited.content[0] as { text: string }).text;
      expect(limitMessage).toContain("Monthly request allowance reached");
      expect(limitMessage).not.toContain("upgrade_plan");
      expect(limitMessage).not.toContain("Stripe");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("requires sealed confirmation before starting a 12-month report and states its quota cost", async () => {
    const orgId = `billing-report-${crypto.randomUUID()}`;
    const { client, server, reportInserts } = await serverFor(orgId);
    try {
      const year = new Date().getUTCFullYear() - 1;
      const result = await client.callTool({ name: "start_sales_report", arguments: { year } });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ needsConfirmation: true });
      expect(result.structuredContent).toHaveProperty("confirmation_token");
      expect((result.content[0] as { text: string }).text).toContain("two monthly request units");
      expect((result.content[0] as { text: string }).text).toContain("0.40%");
      expect(reportInserts).toHaveLength(0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("upgrade_plan", () => {
  async function serverFor(role: "admin" | "member", orgId: string) {
    let stripeCalls = 0;
    const emptySales = (insertCheckout = false): SalesDb => ({
      forTenant: async (_tenant, work) => work({
        rows: async <T extends object>(query: string) =>
          insertCheckout && query.startsWith("INSERT INTO billing_checkout_sessions")
            ? ([{ stripe_session_id: "cs_test_checkout" }] as T[])
            : ([] as T[]),
      } as Tx),
    });
    const tenant = { userId: "billing-user", orgId, role, tier: "shared" as const, databaseBinding: "HYPERDRIVE", requestId: crypto.randomUUID() };
    const sales = emptySales();
    const server = buildServer({
      sales,
      db: env.DB,
      tenant,
      cursors: await cursorSealer("billing-test-key"),
      members: {} as MemberDirectory,
      settingsCache: env.SETTINGS_CACHE,
      embedder: testEmbedder,
      userState: env.USER_STATE.getByName(`org:${orgId}:user:${tenant.userId}`),
      billingUsage: billingUsageFor(env.BILLING_USAGE, tenant),
      billingRegistry: emptySales(true),
      stripe: {
        createCheckoutSession: async () => {
          stripeCalls++;
          return { id: "cs_test_checkout", url: "https://checkout.stripe.com/c/pay/cs_test_checkout" };
        },
        createPortalSession: async () => {
          stripeCalls++;
          return { id: "bps_test_portal", url: "https://billing.stripe.com/p/session/bps_test_portal" };
        },
        expireCheckoutSession: async () => {},
      },
      stripePrices: { pro: "price_test_pro", team: "price_test_team" },
      publicUrl: "https://example.test",
      imports: env.ORDER_IMPORTS,
      reports: env.SALES_REPORT,
      events: env.EVENTS,
      eventHub: env.EVENT_HUB.getByName(`org:${orgId}`),
      confirmKey: env.CONFIRM_STATE_KEY,
      readLimit: env.READ_LIMIT,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "billing-upgrade-test", version: "1.0.0" });
    await client.connect(clientTransport);
    return { client, server, stripeCalls: () => stripeCalls };
  }

  it("allows an admin to start Checkout even when product usage is at its limit, without consuming another request", async () => {
    const orgId = `billing-upgrade-${crypto.randomUUID()}`;
    const { client, server, stripeCalls } = await serverFor("admin", orgId);
    try {
      const result = await client.callTool({ name: "upgrade_plan", arguments: { plan: "pro" } });
      expect(result.isError).toBeFalsy();
      expect(stripeCalls()).toBe(1);
      expect(result.structuredContent).toMatchObject({
        plan: "pro",
        flow: "checkout",
        billing_page_url: "https://checkout.stripe.com/c/pay/cs_test_checkout",
      });
      await expect(billingUsageFor(env.BILLING_USAGE, { orgId, userId: "billing-user" }).get(usagePeriod(), 500))
        .resolves.toMatchObject({ used: 0, remaining: 500 });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("builds URL-mode elicitation params with the required session ID", () => {
    expect(urlElicitationParams(
      "https://checkout.stripe.com/c/pay/cs_test_checkout",
      "cs_test_checkout",
      "Open Stripe Checkout.",
    )).toEqual({
      mode: "url",
      url: "https://checkout.stripe.com/c/pay/cs_test_checkout",
      elicitationId: "cs_test_checkout",
      message: "Open Stripe Checkout.",
    });
  });

  it("refuses a member before creating any Stripe session", async () => {
    const orgId = `billing-member-${crypto.randomUUID()}`;
    const { client, server, stripeCalls } = await serverFor("member", orgId);
    try {
      const result = await client.callTool({ name: "upgrade_plan", arguments: { plan: "pro" } });
      expect(result.isError).toBe(true);
      expect((result.content[0] as { text: string }).text).toContain("Only a company owner or admin");
      expect(stripeCalls()).toBe(0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
