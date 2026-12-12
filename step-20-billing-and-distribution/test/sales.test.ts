/**
 * The answers: every named question and every design comparison, run through
 * a signed-in MCP client against the real Neon dev branch. The expected
 * figures come from the demo data (see NOTES.md), checked against each other
 * so a wrong join or a lost row shows up as a mismatch.
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUESTION_NAMES } from "../src/sales";
import { signedInClient } from "./helpers";
import { DEMO, YEAR, dropCompany, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
type Row = Record<string, unknown>;

let client: Client;
let orgId: string;

beforeAll(async () => {
  ({ client, orgId } = await signedInClient("Saad"));
  expect(await seedCompany(orgId)).toBe(DEMO.orders);
});
afterAll(() => dropCompany(orgId));

async function ask(question: string, extra: Record<string, unknown> = {}): Promise<Row[]> {
  const r: ToolResult = await client.callTool({ name: "answer_business_question", arguments: { question, ...YEAR, ...extra } });
  expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
  return (r.structuredContent as { rows: Row[] }).rows;
}
async function compare(comparison: string) {
  const r = await client.callTool({ name: "compare_designs", arguments: { comparison } });
  expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
  return r.structuredContent as { anomaly: string; flat: Row[]; normalized: Row[]; explanation: string };
}
const sum = (rows: Row[], key: string) => Math.round(rows.reduce((s, r) => s + Number(r[key]), 0) * 100) / 100;

describe("describe_schema reads the live design", () => {
  it("returns the five 3NF tables with the company in every key", async () => {
    const r = await client.callTool({ name: "describe_schema", arguments: {} });
    const tables = (r.structuredContent as { tables: Array<{ table: string; primaryKey: string; foreignKeys: string[]; rowsInYourCompany: number }> }).tables;
    expect(tables.map((t) => t.table)).toEqual(["categories", "customers", "products", "orders", "order_items"]);
    for (const t of tables) expect(t.primaryKey, t.table).toMatch(/^PRIMARY KEY \(org_id, /);
    for (const fk of tables.flatMap((t) => t.foreignKeys)) expect(fk).toMatch(/^FOREIGN KEY \(org_id, .*REFERENCES \w+\(org_id, /);
    expect(Object.fromEntries(tables.map((t) => [t.table, t.rowsInYourCompany]))).toEqual({
      categories: DEMO.categories,
      customers: DEMO.customers,
      products: DEMO.products,
      orders: DEMO.orders,
      order_items: DEMO.orderLines,
    });
  });

  it("explains the copy on purpose: unit_price is the price at the time of sale", async () => {
    const r = await client.callTool({ name: "describe_schema", arguments: {} });
    expect((r.content as Array<{ text: string }>)[0]!.text).toContain("Deliberate copy of the price at the time of sale");
  });
});

describe("answer_business_question: all ten questions", () => {
  it.each(QUESTION_NAMES)("%s answers for the signed-in company", async (question) => {
    // Every customer ordered at some point in the year, so "who didn't order" needs a shorter period.
    const rows = await ask(question, question === "inactive_customers" ? { from: "2026-04-01", to: "2026-04-30" } : {});
    expect(rows.length).toBeGreaterThan(0);
  });

  it("monthly revenue covers 12 months and adds up to the year's revenue", async () => {
    const rows = await ask("monthly_revenue");
    expect(rows.map((r) => r.month)).toEqual(["2025-12", ...Array.from({ length: 11 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`)]);
    expect(sum(rows, "revenue")).toBe(DEMO.revenue);
    expect(sum(rows, "orders")).toBe(DEMO.orders);
  });

  it("the order value summary agrees with the monthly figures", async () => {
    const [row] = await ask("average_order_value");
    expect(row).toMatchObject({ orders: DEMO.orders, revenue: DEMO.revenue });
    expect(row!.average_order_value).toBeCloseTo(DEMO.revenue / DEMO.orders, 1);
  });

  it("categories add up to the total, with shares of about 100%", async () => {
    const rows = await ask("revenue_by_category");
    expect(rows).toHaveLength(DEMO.categories);
    expect(sum(rows, "revenue")).toBe(DEMO.revenue);
    expect(sum(rows, "share_percent")).toBeCloseTo(100, 0);
  });

  it("ranks top products and best customers from highest revenue down, honouring the limit", async () => {
    for (const q of ["top_products", "best_customers"]) {
      const rows = await ask(q, { limit: 3 });
      expect(rows, q).toHaveLength(3);
      const revenues = rows.map((r) => Number(r.revenue));
      expect(revenues, q).toEqual([...revenues].sort((a, b) => b - a));
    }
  });

  it("slow movers include the new product that never sold (it can exist without a sale)", async () => {
    const [first] = await ask("slow_movers", { limit: 1 });
    expect(first).toMatchObject({ product: "Green tea (25 bags)", units_sold: 0, revenue: 0 });
  });

  it("finds the customer who ordered only once, in March, as inactive in April", async () => {
    const rows = await ask("inactive_customers", { from: "2026-04-01", to: "2026-04-30", limit: 50 });
    expect(rows.map((r) => r.customer)).toContain("Gulshan Mart");
  });

  it("keeps the price actually paid when the catalog price changed on 1 July", async () => {
    const rows = await ask("price_changes", { limit: 50 });
    const tea = rows.find((r) => r.product === "Black tea 950g");
    expect(tea).toMatchObject({ list_price_today: 1550, lowest_price_paid: 1450, highest_price_paid: 1550 });
    expect(Number(tea!.lines_at_old_price)).toBeGreaterThan(0);
    // Before the change, every line was at the old price and nothing looks "changed" against itself.
    const firstHalf = await ask("price_changes", { from: "2025-12-01", to: "2026-06-30", limit: 50 });
    expect(firstHalf.find((r) => r.product === "Black tea 950g")).toMatchObject({ lowest_price_paid: 1450, highest_price_paid: 1450 });
  });

  it("lists repeat customers with two or more orders, most orders first", async () => {
    const rows = await ask("repeat_customers", { limit: 50 });
    expect(rows.every((r) => Number(r.orders) >= 2)).toBe(true);
    expect(rows.map((r) => r.customer)).not.toContain("Gulshan Mart");
  });

  it("an empty period answers 'no matching sales' instead of failing", async () => {
    const r = await client.callTool({
      name: "answer_business_question",
      arguments: { question: "top_products", from: "2024-01-01", to: "2024-12-31" },
    });
    expect(r.isError).toBeFalsy();
    expect((r.content as Array<{ text: string }>)[0]!.text).toContain("no matching sales");
  });
});

describe("compare_designs: what the flat spreadsheet gets wrong", () => {
  it("update anomaly: the spreadsheet gives Al-Noor two cities, the customers table one", async () => {
    const c = await compare("customer_cities");
    const alNoor = c.flat.find((r) => r.email === "orders@al-noor.example")!;
    // Oldest first, with dates: the model can see Karachi came BEFORE Hyderabad
    // (ChatGPT once guessed the move backwards from an alphabetical list).
    expect(alNoor.cities_oldest_first).toEqual(["Karachi", "Hyderabad"]);
    expect(alNoor.city_history).toEqual(["Karachi: 32 rows, 2025-12-22 to 2026-06-10", "Hyderabad: 33 rows, 2026-07-15 to 2026-11-19"]);
    expect(c.normalized.find((r) => r.email === "orders@al-noor.example")).toMatchObject({ city: "Hyderabad" });
    const madina = c.flat.find((r) => r.email === "buying@madina-cc.example")!;
    expect(madina.names_in_spreadsheet).toEqual(["Madina Cash & Carry", "Madina Cash and Carry"]);
  });

  it("1NF: several products in one cell become one row each", async () => {
    const c = await compare("multi_product_cells");
    expect(c.flat).toHaveLength(6);
    const cellCount = c.flat.reduce((n, r) => n + String(r.products_in_one_cell).split(";").length, 0);
    expect(c.normalized).toHaveLength(cellCount);
  });

  it("the spreadsheet's naive revenue is too low; the normalized total is complete", async () => {
    const c = await compare("revenue_totals");
    expect(c.normalized[0]).toMatchObject({ order_lines: DEMO.orderLines, revenue: DEMO.revenue });
    expect(Number(c.flat[0]!.naive_revenue)).toBeLessThan(DEMO.revenue);
  });

  it("insert anomaly: a product with no sales exists only in the normalized design", async () => {
    const c = await compare("new_product");
    expect(c.normalized.map((r) => r.product_with_no_sales)).toEqual(["Green tea (25 bags)"]);
    expect(c.flat[0]).toMatchObject({ products_in_spreadsheet: DEMO.products - 1 });
  });

  it("delete anomaly: a one-order customer lives only inside that order in the spreadsheet", async () => {
    const c = await compare("one_time_customers");
    expect(c.flat.map((r) => r.customer)).toContain("Gulshan Mart");
    expect(c.normalized.find((r) => r.customer === "Gulshan Mart")).toMatchObject({ city: "Karachi", orders: 1 });
  });
});
