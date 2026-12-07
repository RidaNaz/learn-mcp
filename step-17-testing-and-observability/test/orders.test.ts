/**
 * The step 6 order tools, through a signed-in MCP client, against the Neon dev
 * branch: paging, filters, one order, summaries, and the transactional write.
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedInClient } from "./helpers";
import { DEMO, YEAR, dropCompany, owner, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
type OrderRow = { order_ref: string; ordered_at: string; customer: string; city: string; lines: number; units: number; total: number };
type Page = { orders: OrderRow[]; matching: number; next_cursor: string | null };
type Detail = { order_ref: string; ordered_at: string; customer: string; lines: Array<{ product: string; quantity: number; unit_price: number; line_total: number }>; total: number };

const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

let client: Client;
let orgId: string;

beforeAll(async () => {
  ({ client, orgId } = await signedInClient("Daniyal"));
  expect(await seedCompany(orgId)).toBe(DEMO.orders);
});
afterAll(() => dropCompany(orgId));

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const r = await client.callTool({ name, arguments: args });
  expect(r.isError, text(r)).toBeFalsy();
  return r.structuredContent as T;
}
const countOrders = async () => Number((await owner().query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1`, [orgId]))[0]!.n);

describe("list_orders pages through orders", () => {
  it("returns the newest orders first, the total that match, and a cursor for more", async () => {
    const page = await call<Page>("list_orders", {});
    expect(page.orders).toHaveLength(10);
    expect(page.matching).toBe(DEMO.orders);
    expect(page.next_cursor).toBeTruthy();
    // The cursor is in the text as well: Claude reads the text, not structuredContent.
    const r = await client.callTool({ name: "list_orders", arguments: {} });
    expect(text(r)).toContain(`cursor: "${page.next_cursor}"`);
    const dates = page.orders.map((o) => o.ordered_at);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("visits every order exactly once when following next_cursor to the end", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Page = await call<Page>("list_orders", { ...YEAR, limit: 25, ...(cursor ? { cursor } : {}) });
      seen.push(...page.orders.map((o) => o.order_ref));
      cursor = page.next_cursor;
      pages++;
    } while (cursor && pages < 20);
    expect(pages).toBe(Math.ceil(DEMO.orders / 25));
    expect(new Set(seen).size).toBe(DEMO.orders);
    expect(seen).toHaveLength(DEMO.orders);
  });

  it("filters by period, customer and product, and the totals add up", async () => {
    const nov = await call<Page>("list_orders", { from: "2026-11-01", to: "2026-11-30", limit: 25 });
    expect(nov.orders.every((o) => o.ordered_at.startsWith("2026-11"))).toBe(true);

    const alNoor = await call<Page>("list_orders", { customer: "al-noor", limit: 25 });
    expect(alNoor.orders.every((o) => o.customer === "Al-Noor General Store")).toBe(true);
    const best = await call<{ rows: Array<{ customer: string; orders: number }> }>("answer_business_question", { question: "best_customers", ...YEAR, limit: 50 });
    expect(alNoor.matching).toBe(best.rows.find((r) => r.customer === "Al-Noor General Store")!.orders);

    const tea = await call<Page>("list_orders", { product: "green tea" });
    expect(tea.matching).toBe(0); // the new product never sold (step 5)
  });

  it("treats % and _ in a filter as plain characters, not wildcards", async () => {
    const page = await call<Page>("list_orders", { customer: "%" });
    expect(page.matching).toBe(0);
  });

  it("refuses a cursor it didn't make, and a backwards period, with a clear message", async () => {
    const bad = await client.callTool({ name: "list_orders", arguments: { cursor: "not-a-cursor" } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("cursor isn't valid");
    const backwards = await client.callTool({ name: "list_orders", arguments: { from: "2026-11-30", to: "2026-11-01" } });
    expect(backwards.isError).toBe(true);
    expect(text(backwards)).toContain("backwards");
  });
});

describe("get_order and get_sales_summary", () => {
  it("shows one order with its lines, and the total matches the list", async () => {
    const [first] = (await call<Page>("list_orders", { limit: 1 })).orders;
    const order = await call<Detail>("get_order", { order_ref: first!.order_ref });
    expect(order.lines).toHaveLength(first!.lines);
    expect(order.total).toBe(first!.total);
  });

  it("answers an unknown order with a clear 'not found'", async () => {
    const r = await client.callTool({ name: "get_order", arguments: { order_ref: "SO-999999" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("No order SO-999999 in your company. Check the reference, or use list_orders to find it.");
  });

  it("summarises by month, product or customer, and every grouping adds up to the same total", async () => {
    const byMonth = await call<{ totals: { orders: number; revenue: number }; rows: Array<{ revenue: number }> }>("get_sales_summary", { group_by: "month", ...YEAR });
    expect(byMonth.totals).toEqual({ orders: DEMO.orders, revenue: DEMO.revenue });
    expect(byMonth.rows).toHaveLength(12);
    const byCustomer = await call<{ rows: Array<{ revenue: number }> }>("get_sales_summary", { group_by: "customer", ...YEAR, limit: 50 });
    const sum = (rows: Array<{ revenue: number }>) => Math.round(rows.reduce((s, r) => s + r.revenue, 0));
    expect(sum(byMonth.rows)).toBe(DEMO.revenue);
    expect(sum(byCustomer.rows)).toBe(DEMO.revenue);
    const top3 = await call<{ rows: unknown[] }>("get_sales_summary", { group_by: "product", ...YEAR, limit: 3 });
    expect(top3.rows).toHaveLength(3);
  });
});

describe("create_order records an order in one transaction", () => {
  it("saves the order and its lines at today's list price, with the next order number", async () => {
    const before = await countOrders();
    const order = await call<Detail>("create_order", {
      customer: "orders@al-noor.example",
      items: [
        { product: "black tea 950g", quantity: 3 },
        { product: "Sugar 1kg", quantity: 10 },
      ],
    });
    expect(order.order_ref).toBe("SO-1218"); // the demo year ends at SO-1217
    expect(order.customer).toBe("Al-Noor General Store");
    expect(order.lines).toEqual([
      { line_no: 1, product: "Black tea 950g", quantity: 3, unit_price: 1550, line_total: 4650 },
      { line_no: 2, product: "Sugar 1kg", quantity: 10, unit_price: 155, line_total: 1550 },
    ]);
    expect(order.total).toBe(6200);
    expect(await countOrders()).toBe(before + 1);

    // It's the newest order now, and get_order reads it back the same.
    expect((await call<Page>("list_orders", { limit: 1 })).orders[0]!.order_ref).toBe("SO-1218");
    expect(await call<Detail>("get_order", { order_ref: "SO-1218" })).toEqual(order);
  });

  it("gives two orders placed at the same moment two different numbers", async () => {
    const place = () => call<Detail>("create_order", { customer: "City Mart", items: [{ product: "Red lentils 1kg", quantity: 1 }] });
    const [a, b] = await Promise.all([place(), place()]);
    expect(a.order_ref).not.toBe(b.order_ref);
  });

  it.each([
    ["an unknown product, even next to a valid one", { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }, { product: "Caviar", quantity: 1 }] }, "No product called 'Caviar'"],
    ["an unknown customer", { customer: "Nobody Ltd", items: [{ product: "Sugar 1kg", quantity: 1 }] }, "No customer called 'Nobody Ltd'"],
  ])("refuses %s and saves nothing at all", async (_label, args, message) => {
    const before = await countOrders();
    const r = await client.callTool({ name: "create_order", arguments: args });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(message);
    expect(await countOrders()).toBe(before);
  });

  it.each([
    ["a price sent by the model", { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1, unit_price: 1 }] }],
    ["the same product twice", { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }, { product: "sugar 1KG", quantity: 2 }] }],
    ["a zero quantity", { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 0 }] }],
    ["no lines", { customer: "City Mart", items: [] }],
    ["a company id", { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }], org_id: "someone-else" }],
  ])("rejects %s before touching the database", async (_label, args) => {
    const before = await countOrders();
    const r = await client.callTool({ name: "create_order", arguments: args });
    expect(r.isError).toBe(true);
    expect(await countOrders()).toBe(before);
  });

  it("refuses an order dated in the future", async () => {
    const r = await client.callTool({ name: "create_order", arguments: { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }], ordered_at: "2999-01-01" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("in the future");
  });
});
