/**
 * The DATA MATRIX (book lesson 19.12): can one company's rows reach another,
 * by any route? Asked twice:
 *  1. of the database directly, as the Worker's role app_rw, table by table;
 *  2. through every MCP tool, as a signed-in user of company A.
 *
 * A and B both get the demo year, so they look alike. Then B gets things only
 * B has: a renamed customer, a new product and an order with a number A never
 * uses. If any of them, or B's company id, shows up for A, that's a leak.
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inTenantTransaction } from "../src/db";
import { COMPARISON_NAMES, QUESTION_NAMES } from "../src/sales";
import { signedInClient } from "./helpers";
import { DEMO, YEAR, appConnection, asApp, dropCompany, owner, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

const TABLES = [
  "public.categories", "public.customers", "public.products", "public.orders", "public.order_items", "staging.flat_sales", "public.company_settings",
  "public.policy_documents", "public.policy_passages", // step 8
  "public.company_playbook", // step 10
  "public.imports", "public.import_rows", // step 12
  "public.sales_reports", // step 13
] as const;
const B_ONLY = { customer: "Bolt-only Traders", product: "Bolt-only saffron 10g", orderRef: "SO-5001" };

let clientA: Client, clientB: Client;
let a: string, b: string;
let bIds: { customerId: string; productId: string; orderId: string };

beforeAll(async () => {
  ({ client: clientA, orgId: a } = await signedInClient("Areeba"));
  ({ client: clientB, orgId: b } = await signedInClient("Bilal"));
  await seedCompany(a);
  await seedCompany(b);
  const sql = owner();
  const [c] = await sql.query(`UPDATE public.customers SET name = $2 WHERE org_id = $1 AND email = 'orders@shaheen.example' RETURNING customer_id::text AS id`, [b, B_ONLY.customer]);
  const [p] = await sql.query(
    `INSERT INTO public.products (org_id, category_id, name, list_price)
     SELECT $1, category_id, $2, 999 FROM public.categories WHERE org_id = $1 ORDER BY category_id LIMIT 1
     RETURNING product_id::text AS id`,
    [b, B_ONLY.product],
  );
  const [o] = await sql.query(`INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at) VALUES ($1, $2, $3, '2026-11-20') RETURNING order_id::text AS id`, [b, B_ONLY.orderRef, c!.id]);
  await sql.query(`INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 1, $3, 7, 999)`, [b, o!.id, p!.id]);
  bIds = { customerId: c!.id, productId: p!.id, orderId: o!.id };
  // Each company's settings row (step 7), so the matrix covers that table too.
  for (const org of [a, b]) {
    await sql.query(`INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'PKR', 7, 50000, 'test')`, [org]);
    // A playbook each (step 10), so the matrix covers that table too.
    await sql.query(`INSERT INTO public.company_playbook (org_id, sales_targets, product_terms, sign_off_steps, updated_by) VALUES ($1, $2, '{}', '{}', 'test')`, [org, [`Target of ${org}`]]);
    // One import with one recorded row each (step 12), so the matrix covers those tables too.
    const importId = crypto.randomUUID();
    await sql.query(`INSERT INTO public.imports (org_id, import_id, started_by, total_rows) VALUES ($1, $2, 'test', 1)`, [org, importId]);
    await sql.query(`INSERT INTO public.import_rows (org_id, import_id, row_no, outcome, reason) VALUES ($1, $2, 1, 'failed', 'test')`, [org, importId]);
    // One sales report each (step 13), so the matrix covers that table too.
    await sql.query(`INSERT INTO public.sales_reports (org_id, report_id, started_by, year, as_of) VALUES ($1, $2, 'test', 2026, '2026-11-30')`, [org, crypto.randomUUID()]);
    // One policy document and passage each (step 8), so the matrix covers those tables too.
    await sql.query(`INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'discounts', 'Discounts', 'test')`, [org]);
    await sql.query(
      `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'discounts', 1, 'A test rule.', $2::vector, 'test')`,
      [org, `[${Array.from({ length: 1024 }, () => 0.01).join(",")}]`],
    );
  }
});
afterAll(async () => {
  await dropCompany(a);
  await dropCompany(b);
});

/** Anything of B's in a result shared with A is a leak. */
function expectNothingOfB(result: unknown, where: string) {
  const json = JSON.stringify(result);
  for (const secret of [b, B_ONLY.customer, B_ONLY.product, B_ONLY.orderRef]) expect(json, `${where} leaked ${secret}`).not.toContain(secret);
}

describe("data matrix, directly in the database as app_rw", () => {
  it.each(TABLES)("%s: with NO company set, the connector sees no rows at all", async (table) => {
    const [row] = await asApp<{ n: number }>(null, `SELECT count(*)::int AS n FROM ${table}`);
    expect(row!.n).toBe(0);
  });

  it.each(TABLES)("%s: with company A set, even a query with no WHERE sees only A's rows", async (table) => {
    const [row] = await asApp<{ mine: number; others: number }>(a, `SELECT count(*) FILTER (WHERE org_id = $1)::int AS mine, count(*) FILTER (WHERE org_id <> $1)::int AS others FROM ${table}`, [a]);
    expect(row!.others).toBe(0);
    expect(row!.mine).toBeGreaterThan(0);
  });

  it("can't write a row for another company (WITH CHECK), or with no company set", async () => {
    const insert = `INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at) VALUES ($1, 'SO-7777', $2, '2026-12-01')`;
    await expect(asApp(a, insert, [b, bIds.customerId])).rejects.toThrow(/row-level security/);
    await expect(asApp(null, insert, [b, bIds.customerId])).rejects.toThrow(/row-level security/);
  });

  it("can't point A's order at B's customer, or A's order line at B's product (the company is in every key)", async () => {
    await expect(
      asApp(a, `INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at) VALUES ($1, 'SO-7778', $2, '2026-12-01')`, [a, bIds.customerId]),
    ).rejects.toThrow(/foreign key/);
    const [order] = await owner().query(`SELECT order_id::text AS id FROM public.orders WHERE org_id = $1 LIMIT 1`, [a]);
    await expect(
      asApp(a, `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 50, $3, 1, 1)`, [a, order!.id, bIds.productId]),
    ).rejects.toThrow(/foreign key/);
  });

  it("a failure halfway through a transaction leaves nothing behind", async () => {
    const client = await appConnection();
    try {
      const [cust] = await owner().query(`SELECT customer_id::text AS id FROM public.customers WHERE org_id = $1 LIMIT 1`, [a]);
      await expect(
        inTenantTransaction(client, a, async (tx) => {
          await tx.rows(`INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at) VALUES ($1, 'SO-7779', $2, '2026-12-01')`, [a, cust!.id]);
          throw new Error("the second step failed");
        }),
      ).rejects.toThrow("the second step failed");
    } finally {
      await client.end().catch(() => {});
    }
    const left = await owner().query(`SELECT 1 FROM public.orders WHERE org_id = $1 AND order_ref = 'SO-7779'`, [a]);
    expect(left).toEqual([]);
  });

  it("one shared connection, A then B, 200 times: each sees only its own, and between them it sees nothing", { timeout: 300_000 }, async () => {
    const client = await appConnection();
    try {
      for (let i = 0; i < 200; i++) {
        const org = i % 2 === 0 ? a : b;
        const [seen] = await inTenantTransaction(
          client,
          org,
          (tx) => tx.rows<{ mine: number; others: number }>(`SELECT count(*) FILTER (WHERE org_id = $1)::int AS mine, count(*) FILTER (WHERE org_id <> $1)::int AS others FROM public.orders`, [org]),
          true,
        );
        expect(seen!.others).toBe(0);
        expect(seen!.mine).toBe(org === a ? DEMO.orders : DEMO.orders + 1);
        // After COMMIT the setting is gone, so the very same connection is back to seeing nothing.
        const { rows } = await client.query(`SELECT coalesce(current_setting('app.tenant_id', true), '') AS company, (SELECT count(*)::int FROM public.orders) AS n`);
        expect(rows[0]).toEqual({ company: "", n: 0 });
      }
    } finally {
      await client.end().catch(() => {});
    }
  });
});

describe("data matrix, through every tool as company A", () => {
  it("describe_schema counts only A's rows", async () => {
    const r = await clientA.callTool({ name: "describe_schema", arguments: {} });
    expectNothingOfB(r, "describe_schema");
    const tables = (r.structuredContent as { tables: Array<{ table: string; rowsInYourCompany: number }> }).tables;
    expect(tables.find((t) => t.table === "products")!.rowsInYourCompany).toBe(DEMO.products);
  });

  it.each(QUESTION_NAMES)("answer_business_question %s shows nothing of B's", async (question) => {
    expectNothingOfB(await clientA.callTool({ name: "answer_business_question", arguments: { question, ...YEAR, limit: 50 } }), question);
  });

  it.each(COMPARISON_NAMES)("compare_designs %s shows nothing of B's", async (comparison) => {
    expectNothingOfB(await clientA.callTool({ name: "compare_designs", arguments: { comparison } }), comparison);
  });

  it.each(["month", "product", "customer"])("get_sales_summary by %s shows nothing of B's", async (group_by) => {
    expectNothingOfB(await clientA.callTool({ name: "get_sales_summary", arguments: { group_by, ...YEAR, limit: 50 } }), group_by);
  });

  it("list_orders, every page, shows nothing of B's", async () => {
    let cursor: string | undefined;
    let pages = 0;
    do {
      const r = await clientA.callTool({ name: "list_orders", arguments: { limit: 25, ...(cursor ? { cursor } : {}) } });
      expectNothingOfB(r, `list_orders page ${pages + 1}`);
      cursor = (r.structuredContent as { next_cursor: string | null }).next_cursor ?? undefined;
      pages++;
    } while (cursor && pages < 20);
    expect(pages).toBe(Math.ceil(DEMO.orders / 25));
  });

  it("B's cursor is refused for A, and finds nothing of B's (cursors are sealed to company and user)", async () => {
    const r = await clientB.callTool({ name: "list_orders", arguments: { limit: 1 } });
    const cursorOfB = (r.structuredContent as { next_cursor: string | null }).next_cursor;
    expect(cursorOfB).toBeTruthy();
    const withB = await clientA.callTool({ name: "list_orders", arguments: { limit: 25, cursor: cursorOfB } });
    expectNothingOfB(withB, "list_orders with B's cursor");
    expect(withB.isError).toBe(true);
  });

  it("get_order: B's order gets exactly the same 'not found' as an order that exists nowhere", async () => {
    const ofB = await clientA.callTool({ name: "get_order", arguments: { order_ref: B_ONLY.orderRef } });
    const nowhere = await clientA.callTool({ name: "get_order", arguments: { order_ref: "SO-5002" } });
    expect(ofB.isError).toBe(true);
    expect(text(ofB).replace(B_ONLY.orderRef, "SO-?")).toBe(text(nowhere).replace("SO-5002", "SO-?"));
  });

  it("create_order: B's customer and B's product are 'not found', word for word like made-up ones", async () => {
    const order = (customer: string, product: string) => clientA.callTool({ name: "create_order", arguments: { customer, items: [{ product, quantity: 1 }] } });
    const bCustomer = await order(B_ONLY.customer, "Sugar 1kg");
    const madeUpCustomer = await order("Bolt-only Imaginary", "Sugar 1kg");
    expect(text(bCustomer).replace(B_ONLY.customer, "?")).toBe(text(madeUpCustomer).replace("Bolt-only Imaginary", "?"));
    const bProduct = await order("City Mart", B_ONLY.product);
    const madeUpProduct = await order("City Mart", "Bolt-only imaginary 10g");
    expect(text(bProduct).replace(B_ONLY.product, "?")).toBe(text(madeUpProduct).replace("Bolt-only imaginary 10g", "?"));
    const [{ n }] = (await owner().query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1`, [a])) as [{ n: number }];
    expect(n).toBe(DEMO.orders);
  });

  it("the schema resource shows nothing of B's", async () => {
    expectNothingOfB(await clientA.readResource({ uri: "stockroom://schema" }), "stockroom://schema");
  });

  it("25 pairs of calls from A and B at the same moment each get their own answer", async () => {
    const totals = await Promise.all(
      Array.from({ length: 25 }, async () => {
        const [ra, rb] = await Promise.all([
          clientA.callTool({ name: "list_orders", arguments: { customer: "only", limit: 5 } }),
          clientB.callTool({ name: "list_orders", arguments: { customer: "only", limit: 5 } }),
        ]);
        return [(ra.structuredContent as { matching: number }).matching, (rb.structuredContent as { matching: number }).matching];
      }),
    );
    // A has no "…only…" customer; B's renamed customer has its demo orders plus SO-5001.
    const [{ n }] = (await owner().query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1 AND customer_id = $2`, [b, bIds.customerId])) as [{ n: number }];
    expect(totals.every(([forA, forB]) => forA === 0 && forB === n)).toBe(true);
  });
});
