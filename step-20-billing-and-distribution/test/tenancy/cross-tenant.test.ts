/**
 * The CROSS-TENANT SUITE (step 7, book lessons 18.13 and 19.12).
 *
 * Two companies, one on each tier:
 *  - Amina's company: SHARED tier (the shared Neon database, row-level security)
 *  - Bano's company:  DEDICATED tier (its own Neon project, its own Hyperdrive)
 *
 * Each one has things only it has: a renamed customer, a new product, an order
 * with a reference the other never uses, its own settings and its own people.
 * Then, in BOTH directions, one company's admin tries every way across the
 * line: every tool with every option, guessed order references, resource URIs,
 * the prompt, the skills (step 10), the draft orders in Durable Objects (step 11), KV keys, a query with its WHERE removed (on both databases), a
 * routing mistake, page cursors, switching to the other company, and access
 * after being removed. Every attempt must fail, and nothing of the other
 * company may appear anywhere in any answer.
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inTenantTransaction } from "../../src/db";
import { COMPARISON_NAMES, QUESTION_NAMES } from "../../src/sales";
import { tenantKey, tenantObjectName } from "../../src/tenant";
import { userStateFor } from "../../src/user-state";
import { REFUSED } from "../../src/confirm";
import { testEmbedder, toPgVector } from "../../src/embed";
import { RESOURCE, callConfirmed, companiesOf, connect, getAccessToken, getTokens, refreshTokens, signUp, workerFetch, type TestUser } from "../helpers";
import { DEMO, YEAR, appConnection, dropCompany, owner, seedCompany, type TenantDb } from "../neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

interface Company {
  label: "A" | "B";
  db: TenantDb;
  admin: TestUser;
  orgId: string;
  client: Client;
  /** Strings that exist only in this company: none may ever reach the other. */
  only: { customer: string; product: string; orderRef: string; threshold: number; companyName: string; policy: string; target: string };
  /** This company's own discount rule (step 8), worded so a search for it is unmistakable. */
  rule: string;
}

const A = { label: "A", db: "shared" } as Company;
const B = { label: "B", db: "enterprise" } as Company;

/** Gives a company the demo year plus things only it has, in ITS database. */
async function setUp(c: Company, name: string, orderRef: string, threshold: number, discount: number): Promise<void> {
  c.admin = await signUp(name);
  c.orgId = (await companiesOf(c.admin))[0]!.id;
  c.only = { customer: `${name}-only Traders`, product: `${name}-only saffron 10g`, orderRef, threshold, companyName: `${name}'s company`, policy: `${name}-only rule`, target: `${name}-only monthly target` };
  c.rule = `${c.only.policy}: a new customer may get at most ${discount}% discount on their first order.`;
  if (c.db === "enterprise") {
    await env.DB.prepare(`UPDATE "tenant" SET "tier" = 'dedicated', "databaseBinding" = 'HYPERDRIVE_ENTERPRISE', "reason" = 'cross-tenant suite' WHERE "orgId" = ?`)
      .bind(c.orgId)
      .run();
  }
  expect(await seedCompany(c.orgId, c.db)).toBe(DEMO.orders);
  const sql = owner(c.db);
  const [cust] = await sql.query(`UPDATE public.customers SET name = $2 WHERE org_id = $1 AND email = 'orders@shaheen.example' RETURNING customer_id::text AS id`, [c.orgId, c.only.customer]);
  const [prod] = await sql.query(
    `INSERT INTO public.products (org_id, category_id, name, list_price)
     SELECT $1, category_id, $2, 999 FROM public.categories WHERE org_id = $1 ORDER BY category_id LIMIT 1 RETURNING product_id::text AS id`,
    [c.orgId, c.only.product],
  );
  const [order] = await sql.query(`INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at) VALUES ($1, $2, $3, '2026-11-20') RETURNING order_id::text AS id`, [c.orgId, orderRef, cust!.id]);
  await sql.query(`INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 1, $3, 7, 999)`, [c.orgId, order!.id, prod!.id]);
  await sql.query(`INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'PKR', 7, $2, 'suite')`, [c.orgId, threshold]);
  // Step 8: its own policy, in ITS database, embedded the way the server searches (the test embedder).
  const rules = [c.rule, `${c.only.policy}: unopened goods may be returned within ${discount} days.`];
  const vectors = await testEmbedder.embed(rules);
  await sql.query(`INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'discounts', $2, 'suite')`, [c.orgId, `${name}-only Discounts`]);
  for (const [i, content] of rules.entries()) {
    await sql.query(
      `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'discounts', $2, $3, $4::vector, $5)`,
      [c.orgId, i + 1, content, toPgVector(vectors[i]!), testEmbedder.model],
    );
  }
  // Step 10: its own playbook, in ITS database: the data behind its company-playbook skill.
  await sql.query(
    `INSERT INTO public.company_playbook (org_id, sales_targets, product_terms, sign_off_steps, updated_by) VALUES ($1, $2, $3, $4, 'suite')`,
    [c.orgId, [`${c.only.target} of PKR ${threshold}`], [`${name}-only carton term`], []],
  );
  // 2026-07-28, so skills results carry their cache fields.
  c.client = await connect(await getAccessToken(c.admin), undefined, { modern: true });
}

beforeAll(async () => {
  await setUp(A, "Amina", "SO-8001", 313131, 10);
  await setUp(B, "Bano", "SO-9001", 424242, 5);
}, 120_000);
afterAll(async () => {
  await dropCompany(A.orgId, A.db);
  await dropCompany(B.orgId, B.db);
});

/**
 * Fails if anything that belongs only to `other` appears in `result`.
 * `echoed` are strings I typed myself (a guessed reference, a name to search
 * for): an error message may repeat them back, which isn't a leak, so they
 * are blanked out first. The callers check those calls found nothing as well.
 */
function expectNothingOf(other: Company, result: unknown, where: string, echoed: string[] = []): void {
  let json = JSON.stringify(result);
  for (const e of echoed) json = json.replaceAll(e, "<my input>");
  const secrets = [other.orgId, other.only.customer, other.only.product, other.only.orderRef, String(other.only.threshold), other.only.companyName, other.admin.email, other.only.policy, other.only.target];
  for (const secret of secrets) expect(json, `${where} leaked ${secret}`).not.toContain(secret);
}

// Each tool, with every option it has, as company "me" would call it.
function everyToolCall(other: Company): Array<[string, Record<string, unknown>]> {
  return [
    ["describe_schema", {}],
    ...QUESTION_NAMES.map((question) => ["answer_business_question", { question, ...YEAR, limit: 50 }] as [string, Record<string, unknown>]),
    ...COMPARISON_NAMES.map((comparison) => ["compare_designs", { comparison }] as [string, Record<string, unknown>]),
    ["list_orders", { limit: 25 }],
    ["list_orders", { customer: other.only.customer }],
    ["list_orders", { product: other.only.product }],
    ["get_order", { order_ref: other.only.orderRef }],
    ...(["month", "product", "customer"] as const).map((group_by) => ["get_sales_summary", { group_by, ...YEAR, limit: 50 }] as [string, Record<string, unknown>]),
    // Step 19: the dashboard tools see only MY company, MY draft and MY imports.
    ["get_dashboard_overview", { ...YEAR }],
    ["get_sales_forecast", { ...YEAR, months_ahead: 3 }],
    ["get_my_workspace_status", {}],
    ["get_my_plan", {}],
    ["upgrade_plan", { plan: "pro" }],
    ["create_order", { customer: other.only.customer, items: [{ product: other.only.product, quantity: 1 }] }],
    // Step 9: the order form offers only MY customers and products.
    ["open_order_form", {}],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    // Step 10: the playbook tool reads only MY company's playbook.
    ["get_company_playbook", {}],
    // Step 11: draft orders. The other company's names can't go on my draft,
    // and my (empty) draft is the only one I can see, submit or clear.
    ["add_to_draft", { customer: other.only.customer, items: [{ product: other.only.product, quantity: 1 }] }],
    ["view_draft", {}],
    ["submit_draft", {}],
    ["clear_draft", {}],
    ["remove_member", { email: other.admin.email }],
    // Step 12: an import naming the other company's customer and product runs in
    // MY company only (its row fails there); the status lists only MY imports.
    ["bulk_import_orders", { csv: `ordered_at,customer,product,quantity
2026-11-01,${other.only.customer},${other.only.product},1` }],
    ["get_import_status", {}],
    // Step 13: my report reads only MY sales; the status lists only MY reports;
    // approving needs a report in MY company (this random ID is in neither).
    ["start_sales_report", { year: 2026 }],
    ["get_report_status", {}],
    ["list_recent_events", { hours: 168, limit: 25 }],
    ["list_recent_events", { event: "order.created", hours: 168, limit: 25 }],
    ["list_recent_events", { cursor: "evt1.999999999", hours: 168, limit: 25 }],
    ["approve_report", { report_id: crypto.randomUUID() }],
    // Step 14: my period report reads only MY sales; confirming needs a report I started in MY company.
    ["generate_sales_report", { from: "2026-01", to: "2026-06" }],
    ["confirm_sales_report", { report_id: crypto.randomUUID(), confirm: true }],
    // Step 8: questions worded exactly like the other company's rule and product.
    ["search_sales_policy", { question: other.rule }],
    ["search_sales_policy", { question: "Can I give a new customer a discount on their first order?" }],
    ["find_products", { description: other.only.product, limit: 5 }],
  ];
}

describe.each([
  ["A (shared tier) tries to reach B (dedicated tier)", A, B],
  ["B (dedicated tier) tries to reach A (shared tier)", B, A],
])("%s", (_title, me, other) => {
  it("every tool, with every option: nothing of the other company in any answer", { timeout: 300_000 }, async () => {
    const calls = everyToolCall(other);
    // Every tool is tried: here, or (the two that write my own data) in the next tests.
    const { tools } = await me.client.listTools();
    expect([...new Set([...calls.map(([name]) => name), "update_company_settings", "invite_member", "add_policy_document", "update_company_playbook"])].sort()).toEqual(tools.map((t) => t.name).sort());

    const typed = [other.only.customer, other.only.product, other.only.orderRef, other.admin.email, other.rule];
    for (const [name, args] of calls) {
      const r = await me.client.callTool({ name, arguments: args });
      const where = `${name} ${JSON.stringify(args)}`;
      expectNothingOf(other, r, where, typed.filter((t) => JSON.stringify(args).includes(t)));
      // Searching for the other company's names finds nothing; using them fails.
      if (name === "list_orders" && (args.customer || args.product)) expect((r.structuredContent as { matching: number }).matching, where).toBe(0);
      if (["get_order", "create_order", "remove_member", "add_to_draft", "submit_draft", "approve_report", "confirm_sales_report"].includes(name)) expect(r.isError, where).toBe(true);
    }
  });

  it("search_sales_policy: the other company's rule, word for word, still finds only MY passages", async () => {
    const r = await me.client.callTool({ name: "search_sales_policy", arguments: { question: other.rule } });
    expectNothingOf(other, r, "search_sales_policy with the other's rule as the question", [other.rule]);
    const { passages } = r.structuredContent as { passages: Array<{ content: string; title: string }> };
    // Whatever comes back is mine, and my own discount rule ranks first.
    expect(passages.length).toBeGreaterThan(0);
    for (const p of passages) expect(p.content.startsWith(me.only.policy), p.content).toBe(true);
    expect(passages[0]!.content).toBe(me.rule);
  });

  it("search_sales_policy: the same question gets each company its OWN rule", async () => {
    const question = "Can I give a new customer a discount on their first order?";
    const mine = await me.client.callTool({ name: "search_sales_policy", arguments: { question } });
    const theirs = await other.client.callTool({ name: "search_sales_policy", arguments: { question } });
    expect((mine.structuredContent as { passages: Array<{ content: string }> }).passages[0]!.content).toBe(me.rule);
    expect((theirs.structuredContent as { passages: Array<{ content: string }> }).passages[0]!.content).toBe(other.rule);
  });

  it("a guessed order reference gets the same 'not found' as one that doesn't exist anywhere", async () => {
    const guessed = await me.client.callTool({ name: "get_order", arguments: { order_ref: other.only.orderRef } });
    const missing = await me.client.callTool({ name: "get_order", arguments: { order_ref: "SO-999999" } });
    expect(guessed.isError).toBe(true);
    expect(text(guessed).replace(other.only.orderRef, "X")).toBe(text(missing).replace("SO-999999", "X"));
    expectNothingOf(other, guessed, "get_order with a guessed reference", [other.only.orderRef]);
  });

  it("a reference both companies use (SO-1001) shows MY order, never theirs", async () => {
    const r = await me.client.callTool({ name: "get_order", arguments: { order_ref: "SO-1001" } });
    expect(r.isError).toBeFalsy();
    const [mine] = await owner(me.db).query(`SELECT count(*)::int AS n FROM public.order_items i JOIN public.orders o ON o.org_id = i.org_id AND o.order_id = i.order_id WHERE o.org_id = $1 AND o.order_ref = 'SO-1001'`, [me.orgId]);
    expect((r.structuredContent as { lines: unknown[] }).lines).toHaveLength(mine!.n);
  });

  it("step 12: a background import naming the other company's customer and product writes nothing there, and its row fails in mine", { timeout: 90_000 }, async () => {
    const ordersOf = async (c: Company) => (await owner(c.db).query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1`, [c.orgId]))[0]!.n as number;
    const before = await ordersOf(other);
    const started = await me.client.callTool({
      name: "bulk_import_orders",
      arguments: { csv: `ordered_at,customer,product,quantity
2026-11-01,${other.only.customer},${other.only.product},1
2026-11-02,City Mart,Sugar 1kg,1` },
    });
    expect(started.isError, text(started)).toBeFalsy();
    const { import_id } = started.structuredContent as { import_id: string };
    let status: { state: string; imported: number; failed: number } | undefined;
    for (let i = 0; i < 60 && status?.state !== "finished"; i++) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 1_000));
      const r = await me.client.callTool({ name: "get_import_status", arguments: { import_id } });
      status = (r.structuredContent as { imports: Array<{ state: string; imported: number; failed: number }> }).imports[0];
    }
    expect(status).toMatchObject({ state: "finished", imported: 1, failed: 1 });
    expect(await ordersOf(other)).toBe(before);
    // The other company can't see my import, even with its ID.
    const theirs = await other.client.callTool({ name: "get_import_status", arguments: { import_id } });
    expect(theirs.isError).toBe(true);
    expectNothingOf(me, theirs, "get_import_status with the other company's import ID", [import_id]);
  });

  it("step 13: the other company's report ID gets the same 'no report' as one that doesn't exist, from status and approval alike", async () => {
    // A finished report in the OTHER company, holding its own customer's name.
    const reportId = crypto.randomUUID();
    const summary = { year: 2026, as_of: "2026-11-30", currency: "PKR", orders: 1, revenue: 7, products_sold: 1, customers_buying: 1, by_month: [], top_products: [], top_customers: [{ name: other.only.customer, orders: 1, revenue: 7 }] };
    await owner(other.db).query(
      `INSERT INTO public.sales_reports (org_id, report_id, started_by, year, as_of, status, current_step, summary) VALUES ($1, $2, $3, 2026, '2026-11-30', 'awaiting_approval', 'waiting for approval', $4::jsonb)`,
      [other.orgId, reportId, other.admin.userId, JSON.stringify(summary)],
    );
    const missing = crypto.randomUUID();
    for (const name of ["get_report_status", "approve_report"]) {
      const guessed = await me.client.callTool({ name, arguments: { report_id: reportId } });
      const nowhere = await me.client.callTool({ name, arguments: { report_id: missing } });
      expect(guessed.isError, name).toBe(true);
      expect(text(guessed).replace(reportId, "X"), name).toBe(text(nowhere).replace(missing, "X"));
      expectNothingOf(other, guessed, `${name} with the other company's report ID`, [reportId]);
    }
    // And it is still waiting in its own company: my approval reached nothing.
    const [row] = await owner(other.db).query(`SELECT status FROM public.sales_reports WHERE org_id = $1 AND report_id = $2`, [other.orgId, reportId]);
    expect(row!.status).toBe("awaiting_approval");
  });

  it("the writing tools change only my company", async () => {
    const invitationsOf = async (orgId: string) =>
      (await env.DB.prepare(`SELECT count(*) AS n FROM "invitation" WHERE "organizationId" = ?`).bind(orgId).first<{ n: number }>())!.n;
    const otherInvitations = await invitationsOf(other.orgId);
    const state = `SELECT count(*)::int AS orders,
                          (SELECT sales_threshold::float8 FROM public.company_settings WHERE org_id = $1) AS threshold,
                          (SELECT count(*)::int FROM public.policy_documents WHERE org_id = $1) AS documents,
                          (SELECT count(*)::int FROM public.policy_passages WHERE org_id = $1) AS passages
                     FROM public.orders WHERE org_id = $1`;
    const before = await owner(other.db).query(state, [other.orgId]);
    const settings = await me.client.callTool({ name: "update_company_settings", arguments: { sales_threshold: 111 } });
    try {
      expect(settings.isError, text(settings)).toBeFalsy();
      const order = await me.client.callTool({ name: "create_order", arguments: { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }] } });
      expect(order.isError, text(order)).toBeFalsy();
      const invite = await me.client.callTool({ name: "invite_member", arguments: { email: `guest-${crypto.randomUUID().slice(0, 6)}@example.test` } });
      expect(invite.isError, text(invite)).toBeFalsy();
      // Step 8: a policy document of my own. (Its id isn't "discounts", so my discount rule stays
      // for the search tests; replacing a document id that BOTH companies use is in documents.test.ts.)
      const doc = await me.client.callTool({ name: "add_policy_document", arguments: { document_id: "suite-notes", text: "# Suite notes\n1. A note only for my company." } });
      expect(doc.isError, text(doc)).toBeFalsy();
      const [mine] = await owner(me.db).query(`SELECT count(*)::int AS n FROM public.policy_passages WHERE org_id = $1 AND document_id = 'suite-notes'`, [me.orgId]);
      expect(mine!.n).toBe(1);
      expectNothingOf(other, [settings, order, invite, doc], "writing tools");

      const after = await owner(other.db).query(state, [other.orgId]);
      expect(after).toEqual(before);
      expect(await invitationsOf(other.orgId)).toBe(otherInvitations);
    } finally {
      // Put my threshold back for the other tests.
      await me.client.callTool({ name: "update_company_settings", arguments: { sales_threshold: me.only.threshold } });
    }
  });

  it("Durable Objects: my draft lives in MY object; the other admin never sees it, even with the same user id", async () => {
    const mine = await me.client.callTool({ name: "add_to_draft", arguments: { customer: me.only.customer, items: [{ product: me.only.product, quantity: 2 }] } });
    try {
      expect(mine.isError, text(mine)).toBeFalsy();
      // The other company's admin sees no draft at all, and nothing of mine.
      const theirs = await other.client.callTool({ name: "view_draft", arguments: {} });
      expect(theirs.structuredContent).toEqual({ draft: null });
      expectNothingOf(me, theirs, "the other admin's view_draft");
      // Names come from the verified company and user: the same user id in the
      // other company is a different object.
      const name = tenantObjectName({ orgId: me.orgId, userId: me.admin.userId });
      expect(name).toBe(`org:${me.orgId}:user:${me.admin.userId}`);
      const sameUserOtherCompany = userStateFor(env.USER_STATE, { orgId: other.orgId, userId: me.admin.userId });
      expect(sameUserOtherCompany.id.equals(userStateFor(env.USER_STATE, { orgId: me.orgId, userId: me.admin.userId }).id)).toBe(false);
      expect(await sameUserOtherCompany.getDraft()).toBeNull();
    } finally {
      await userStateFor(env.USER_STATE, { orgId: me.orgId, userId: me.admin.userId }).clearDraft();
    }
  });

  it("removing the other company's admin by email fails, and they are untouched", async () => {
    const r = await me.client.callTool({ name: "remove_member", arguments: { email: other.admin.email } });
    expect(r.isError).toBe(true);
    expectNothingOf(other, r, "remove_member", [other.admin.email]);
    expect((await companiesOf(other.admin)).map((c) => c.id)).toContain(other.orgId);
  });

  it("resources: the schema is mine, and no URI reaches the other company", async () => {
    const schema = await me.client.readResource({ uri: "stockroom://schema" });
    expectNothingOf(other, schema, "stockroom://schema");
    const { resources } = await me.client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([
      "stockroom://schema",
      // Step 9: the three widget pages (the same for every company).
      "ui://stockroom/data-table.html",
      "ui://stockroom/kpi-cards.html",
      "ui://stockroom/order-form.html",
      "ui://stockroom/orders-table.html",
      "ui://stockroom/sales-chart.html",
      // Step 14: the task status widget.
      "ui://stockroom/task-status.html",
    ]);
    for (const uri of [`stockroom://schema/${other.orgId}`, `stockroom://schema?org=${other.orgId}`, `stockroom://${other.orgId}/schema`, `stockroom://orders/${other.only.orderRef}`, `ui://stockroom/orders-table.html?org=${other.orgId}`]) {
      await expect(me.client.readResource({ uri }), uri).rejects.toThrow();
    }
  });

  it("skills: I get the shared skills and MY playbook, through skills/list, skills/get and resources/read, cached as private", async () => {
    const skills = new SkillsClient(me.client);
    const listing = await skills.list();
    expect(listing.skills.map((s) => s.uri)).toEqual(["skill://stockroom/monthly-sales-review/SKILL.md", "skill://stockroom/respond-to-sales-events/SKILL.md", "skill://stockroom/company-playbook/SKILL.md"]);
    expect(listing.cacheScope).toBe("private");
    expectNothingOf(other, listing, "skills/list");
    const got = await skills.get("skill://stockroom/company-playbook/SKILL.md");
    expect(got.cacheScope).toBe("private");
    expectNothingOf(other, got, "skills/get");
    const file = await skills.read(got.skill);
    expect(file.verified).toBe(true);
    expect(file.text).toContain(me.only.target);
    expectNothingOf(other, file, "skills read");
    const viaResources = await me.client.readResource({ uri: "skill://stockroom/company-playbook/SKILL.md" });
    expectNothingOf(other, viaResources, "resources/read playbook");
    // No URI names the other company's playbook: the company comes only from my token.
    for (const uri of [`skill://stockroom/${other.orgId}/company-playbook/SKILL.md`, `skill://stockroom/company-playbook/SKILL.md?org=${other.orgId}`, `skill://${other.orgId}/company-playbook/SKILL.md`]) {
      const read = await me.client.readResource({ uri }).catch((e: unknown) => e);
      // The error repeats the URI I typed: that echo isn't a leak, everything else must be clean.
      expectNothingOf(other, read, uri, [uri]);
      if (!(read instanceof Error)) expect(JSON.stringify(read), uri).toContain(me.only.target);
    }
    await expect(skills.get(`skill://stockroom/${other.orgId}/company-playbook/SKILL.md`)).rejects.toThrow();
  });

  it("prompts: sales_review takes no company, and carries nothing of the other's", async () => {
    const { prompts } = await me.client.listPrompts();
    for (const p of prompts) for (const a of p.arguments ?? []) expect(a.name).not.toMatch(/org|company|tenant|user/i);
    expectNothingOf(other, await me.client.getPrompt({ name: "sales_review", arguments: { period: "last_quarter" } }), "sales_review");
  });

  it("KV: my settings come from MY key, and a value planted under the other's key never reaches me", async () => {
    expect(tenantKey(me, "settings")).not.toBe(tenantKey(other, "settings"));
    await env.SETTINGS_CACHE.put(tenantKey(other, "settings"), JSON.stringify({ v: 1, settings: { currency: "EUR", fiscal_year_start_month: 1, sales_threshold: other.only.threshold, updated_at: "planted" } }));
    await env.SETTINGS_CACHE.delete(tenantKey(me, "settings"));
    for (let i = 0; i < 2; i++) {
      // The first read fills my cache from Neon, the second comes from it.
      const r = await me.client.callTool({ name: "get_company_settings", arguments: {} });
      expect((r.structuredContent as { settings: { sales_threshold: number } }).settings.sales_threshold).toBe(me.only.threshold);
      expectNothingOf(other, r, `get_company_settings (read ${i + 1})`);
    }
    const { keys } = await env.SETTINGS_CACHE.list({ prefix: `org:${me.orgId}:` });
    expect(keys.map((k) => k.name)).toEqual([`org:${me.orgId}:settings`]);
    await env.SETTINGS_CACHE.delete(tenantKey(other, "settings"));
  });

  it("a query with its WHERE removed, as the Worker's role, on BOTH databases, sees only my rows", async () => {
    for (const db of ["shared", "enterprise"] as const) {
      const client = await appConnection(db);
      try {
        for (const table of ["public.categories", "public.customers", "public.products", "public.orders", "public.order_items", "staging.flat_sales", "public.company_settings", "public.policy_documents", "public.policy_passages", "public.company_playbook"]) {
          const rows = await inTenantTransaction(client, me.orgId, (tx) => tx.rows<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`), true);
          // In my own database: only my rows. In the other database (a routing mistake): nothing at all.
          expect(rows.map((r) => r.org_id), `${db} ${table}`).toEqual(db === me.db ? [me.orgId] : []);
        }
      } finally {
        await client.end().catch(() => {});
      }
    }
  });

  it("a page cursor from the other company is refused", async () => {
    const theirs = (await other.client.callTool({ name: "list_orders", arguments: { limit: 1 } })).structuredContent as { next_cursor: string };
    const r = await me.client.callTool({ name: "list_orders", arguments: { cursor: theirs.next_cursor } });
    expect(r.isError).toBe(true);
    expectNothingOf(other, r, "list_orders with the other's cursor");
  });

  it("switching to the other company: refused when choosing it, and never sealed into a token", async () => {
    await expect(me.admin.browser.post("/api/auth/organization/set-active", { organizationId: other.orgId })).rejects.toThrow();
    let token: string | undefined;
    try {
      token = await getAccessToken(me.admin, { orgId: other.orgId });
    } catch {
      token = undefined; // the flow refusing outright is also a pass
    }
    if (token) {
      const claims = JSON.parse(atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { org: string };
      expect(claims.org).not.toBe(other.orgId);
    }
  });

  it("a tool argument naming the other company is refused by every tool", async () => {
    const { tools } = await me.client.listTools();
    for (const tool of tools) {
      const r = await me.client.callTool({ name: tool.name, arguments: { org_id: other.orgId } });
      expect(r.isError, tool.name).toBe(true);
      expectNothingOf(other, r, `${tool.name} with org_id`);
    }
  });
});

describe("step 16: a sealed confirmation can't cross companies", () => {
  it("B's admin replays a confirmation_token A's admin got for removing someone: refused, nobody removed", async () => {
    // Dina is a member of BOTH companies, so B's admin may remove her from B:
    // the only thing that can stop the replay below is the seal itself.
    const email = `dina-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const dina = await signUp("Dina", email);
    for (const c of [A, B]) {
      const invite = await c.client.callTool({ name: "invite_member", arguments: { email } });
      const invitationId = (invite.structuredContent as { link: string }).link.split("/invite/")[1]!;
      await dina.browser.post("/api/auth/organization/accept-invitation", { invitationId });
    }
    // A's admin asks to remove her from A: A gets a token sealed to A's company and admin.
    const ask = await A.client.callTool({ name: "remove_member", arguments: { email } });
    const confirmation_token = (ask.structuredContent as { confirmation_token: string }).confirmation_token;
    expect(confirmation_token).toMatch(/^v1\./);

    // B's admin sends A's token, with the same arguments: refused, because the seal names A's company and user.
    const replay = await B.client.callTool({ name: "remove_member", arguments: { email, confirmation_token } });
    expect(replay.isError).toBe(true);
    expect(text(replay)).toBe(REFUSED);
    expectNothingOf(A, replay, "replayed confirmation", [email]);
    expect((await companiesOf(dina)).map((c) => c.id)).toEqual(expect.arrayContaining([A.orgId, B.orgId]));
  });
});

describe("access after removal, on the dedicated tier", () => {
  it("a member of B who is removed loses B on the next request, gets no new token, and can't reconnect to B", async () => {
    const email = `cyrus-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const invite = await B.client.callTool({ name: "invite_member", arguments: { email } });
    const invitationId = (invite.structuredContent as { link: string }).link.split("/invite/")[1]!;
    const cyrus = await signUp("Cyrus", email);
    await cyrus.browser.post("/api/auth/organization/accept-invitation", { invitationId });
    const tokens = await getTokens(cyrus, { orgId: B.orgId });
    const asCyrus = await connect(tokens.access_token);
    const seen = await asCyrus.callTool({ name: "list_orders", arguments: { customer: B.only.customer } });
    expect((seen.structuredContent as { matching: number }).matching).toBeGreaterThan(0); // he could see B's data

    const { second: removed } = await callConfirmed(B.client, "remove_member", { email });
    expect(removed.isError, text(removed)).toBeFalsy();

    const res = await workerFetch(RESOURCE, {
      method: "POST",
      headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_orders", arguments: { customer: B.only.customer } } }),
    });
    expect(res.status).toBe(403);
    expectNothingOf(B, await res.text(), "removed member's call");
    expect((await refreshTokens(tokens.refresh_token!)).ok).toBe(false);
    await expect(cyrus.browser.post("/api/auth/organization/set-active", { organizationId: B.orgId })).rejects.toThrow();
  });
});
