/**
 * The MCP surface of step 05: which tools, resources and prompts exist, how
 * they're described, and how they refuse bad input. Signed in for real, with
 * the demo data copied into the test company on the Neon dev branch.
 */
import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultPeriod } from "../src/sales";
import type { SalesDb } from "../src/db";
import { buildServer } from "../src/server";
import { cursorSealer } from "../src/cursor";
import type { MemberDirectory } from "../src/members";
import { signedInClient } from "./helpers";
import { dropCompany, seedCompany } from "./neon";
import { testEmbedder } from "../src/embed";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

let client: Client;
let orgId: string;

beforeAll(async () => {
  ({ client, orgId } = await signedInClient("Ayesha"));
  await seedCompany(orgId);
});
afterAll(() => dropCompany(orgId));

describe("tools: design", () => {
  it("offers the step 5 tools, the step 6 order tools, the step 7 company tools, the step 8 search tools, the step 9 order form, the step 10 playbook tools, the step 11 draft tools, the step 12 import tools, the step 13 report tools, the step 14 task tools, the step 15 events fallback and the step 19 dashboard tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "confirm_sales_report",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_playbook",
      "get_company_settings",
      "get_dashboard_overview",
      "get_import_status",
      "get_my_plan",
      "get_my_workspace_status",
      "get_order",
      "get_report_status",
      "get_sales_forecast",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "open_order_form",
      "remove_member",
      "search_sales_policy",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
  });

  it("marks only the writing tools as not read-only, only remove_member, add_policy_document (it replaces), clear_draft and update_company_playbook (it replaces, step 16) as destructive; each has a title and a description that says when to use it", async () => {
    const writers = ["create_order", "update_company_settings", "update_company_playbook", "invite_member", "remove_member", "add_policy_document", "add_to_draft", "clear_draft", "submit_draft", "bulk_import_orders", "start_sales_report", "approve_report", "generate_sales_report", "confirm_sales_report", "upgrade_plan"];
    const destructive = ["remove_member", "add_policy_document", "clear_draft", "update_company_playbook"];
    const { tools } = await client.listTools();
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(!writers.includes(t.name));
      expect(t.annotations?.destructiveHint, t.name).toBe(destructive.includes(t.name));
      expect(t.title, t.name).toBeTruthy();
      expect(t.description!.length, t.name).toBeGreaterThan(80);
    }
  });

  it("uses only regex patterns every client can compile (no \p{...}: ChatGPT's Python client refused to connect over one)", async () => {
    const patterns: string[] = [];
    const walk = (o: unknown): void => {
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) k === "pattern" && typeof v === "string" ? patterns.push(v) : walk(v);
    };
    for (const t of (await client.listTools()).tools) (walk(t.inputSchema), walk(t.outputSchema));
    expect(patterns.length).toBeGreaterThan(0);
    // Unicode property escapes (\p{...}) and \u{...} are JavaScript-only; Python's re rejects them.
    expect(patterns.filter((p) => /\\[pPu]\{/.test(p))).toEqual([]);
  });

  it("offers the ten named questions as an enum, and no input that could carry SQL", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "answer_business_question")!;
    const props = tool.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(Object.keys(props).sort()).toEqual(["from", "limit", "question", "to"]);
    expect(props.question!.enum).toHaveLength(10);
    expect(props.question!.enum).toEqual(
      expect.arrayContaining(["monthly_revenue", "top_products", "best_customers", "slow_movers", "price_changes"]),
    );
  });
});

describe("tools: refusing bad input with clear, recoverable errors", () => {
  it("rejects an extra 'sql' argument instead of ignoring it", async () => {
    const r = await client.callTool({ name: "answer_business_question", arguments: { question: "top_products", sql: "DROP TABLE orders" } });
    expect(r.isError).toBe(true);
  });

  it("rejects a question that isn't one of the ten", async () => {
    const r = await client.callTool({ name: "answer_business_question", arguments: { question: "all_passwords" } });
    expect(r.isError).toBe(true);
  });

  it("rejects an impossible date and a backwards period, saying how to fix it", async () => {
    const bad = await client.callTool({ name: "answer_business_question", arguments: { question: "monthly_revenue", from: "2026-02-30" } });
    expect(bad.isError).toBe(true);

    const backwards = await client.callTool({
      name: "answer_business_question",
      arguments: { question: "monthly_revenue", from: "2026-06-01", to: "2026-01-01" },
    });
    expect(backwards.isError).toBe(true);
    expect(text(backwards)).toContain("Swap them");
  });

  it("caps the period at three years and the list size at 50", async () => {
    const long = await client.callTool({
      name: "answer_business_question",
      arguments: { question: "monthly_revenue", from: "2020-01-01", to: "2026-01-01" },
    });
    expect(long.isError).toBe(true);
    expect(text(long)).toContain("maximum is 3 years");

    const big = await client.callTool({ name: "answer_business_question", arguments: { question: "top_products", limit: 500 } });
    expect(big.isError).toBe(true);
  });

  it("hides database internals: a Postgres failure becomes a short, recoverable message", async () => {
    // A stand-in database that fails the way Postgres does, naming a table.
    let queries = 0;
    const failing: SalesDb = {
      forTenant: async (_tenant, work) => {
        if (queries++ === 0) return work({ rows: async () => [] } as never);
        throw new Error('relation "secret_payroll" does not exist');
      },
    };
    const server = buildServer({ sales: failing, db: env.DB, tenant: { userId: "u", orgId: "o", role: "admin", tier: "shared", databaseBinding: "HYPERDRIVE", requestId: "r" }, cursors: await cursorSealer("test-secret"), members: {} as MemberDirectory, settingsCache: env.SETTINGS_CACHE, embedder: testEmbedder, userState: env.USER_STATE.getByName("org:o:user:u"), billingUsage: env.BILLING_USAGE.getByName("org:o"), billingRegistry: failing, stripe: { createCheckoutSession: async () => ({ id: "cs_test_checkout", url: "https://checkout.stripe.com/c/pay/cs_test_checkout" }), createPortalSession: async () => ({ id: "bps_test_portal", url: "https://billing.stripe.com/p/session/bps_test_portal" }), expireCheckoutSession: async () => {} }, stripePrices: { pro: "price_test_pro", team: "price_test_team" }, publicUrl: "https://example.test", imports: env.ORDER_IMPORTS, reports: env.SALES_REPORT, events: env.EVENTS, eventHub: env.EVENT_HUB.getByName("org:o"), confirmKey: env.CONFIRM_STATE_KEY, readLimit: env.READ_LIMIT }); // this test calls no member tool
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const direct = new Client({ name: "db-failure-test", version: "1.0.0" });
    await direct.connect(clientSide);

    const r = await direct.callTool({ name: "answer_business_question", arguments: { question: "top_products" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("temporarily unavailable");
    expect(text(r)).not.toContain("secret_payroll");
  });

  it("defaults to the last 12 full months", () => {
    expect(defaultPeriod(new Date("2026-12-03T10:00:00Z"))).toEqual({ from: "2025-12-01", to: "2026-11-30" });
    expect(defaultPeriod(new Date("2026-01-15T00:00:00Z"))).toEqual({ from: "2025-01-01", to: "2025-12-31" });
  });
});

describe("step 03 primitives, now about sales", () => {
  it("lists the schema resource and reads it as Markdown with the ER diagram", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([
      "stockroom://schema",
      // Step 9: the widget pages (the same for every company); step 14 adds the report status, step 20 the KPI cards and data table.
      "ui://stockroom/data-table.html",
      "ui://stockroom/kpi-cards.html",
      "ui://stockroom/order-form.html",
      "ui://stockroom/orders-table.html",
      "ui://stockroom/sales-chart.html",
      "ui://stockroom/task-status.html",
    ]);
    const read = await client.readResource({ uri: "stockroom://schema" });
    const body = (read.contents[0] as { text: string }).text;
    expect(body).toContain("```mermaid");
    expect(body).toContain("erDiagram");
    expect(body).toContain("### order_items (534 rows in your company)");
  });

  it("offers the sales_review prompt, which points the model at the fixed questions", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(["sales_review"]);
    const p = await client.getPrompt({ name: "sales_review", arguments: { period: "last_month" } });
    const body = (p.messages[0]!.content as { text: string }).text;
    expect(body).toContain("answer_business_question");
    expect(body).toContain("last month");
  });

  it("rejects a prompt period that isn't offered", async () => {
    await expect(client.getPrompt({ name: "sales_review", arguments: { period: "forever" } })).rejects.toThrow();
  });
});
