/**
 * Step 9: the MCP Apps widgets.
 *
 *  - Linkage: the three widget tools name a ui:// resource in _meta.ui, and
 *    that resource is listed and served with the MCP Apps mime type.
 *  - The pages are self-contained (no outside script, style or fetch) and the
 *    same for every company: data arrives only in the tool result.
 *  - Every widget tool still answers in text, for hosts without widgets.
 *  - open_order_form offers this company's customers and products only.
 *  - The widgets' pure helpers (chart bars, axis, order estimate).
 * Rendering itself is checked by hand in Claude and ChatGPT (NOTES.md).
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedInClient } from "./helpers";
import { dropCompany, seedCompany } from "./neon";
import { WIDGETS } from "../src/widget-page";
import { changeLabel, chartBars, estimateTotal, formatCell, kpiValue, niceMax, pkr, pkrShort, reportProgress } from "../widgets/shared/format";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ type: string; text?: string }>).filter((c) => c.type === "text").map((c) => c.text).join("\n");
const MIME = "text/html;profile=mcp-app";
const LINKED = {
  list_orders: "orders-table",
  get_sales_summary: "sales-chart",
  open_order_form: "order-form",
  generate_sales_report: "task-status",
  // Step 19: the dashboard intents.
  answer_business_question: "data-table",
  get_dashboard_overview: "kpi-cards",
  get_sales_forecast: "sales-chart",
  get_my_workspace_status: "kpi-cards",
  get_my_plan: "kpi-cards",
} as const;

let asAyaan: Client, asBano: Client;
let ayaanOrg: string, banoOrg: string;

beforeAll(async () => {
  ({ client: asAyaan, orgId: ayaanOrg } = await signedInClient("Ayaan"));
  await seedCompany(ayaanOrg);
  // Bano's company is empty: no customers, products or orders.
  ({ client: asBano, orgId: banoOrg } = await signedInClient("Bano"));
}, 120_000);
afterAll(async () => {
  await dropCompany(ayaanOrg);
  await dropCompany(banoOrg);
});

describe("tool → widget linkage", () => {
  it("each widget tool names its ui:// page (the LINKED table); no other tool does", async () => {
    const { tools } = await asAyaan.listTools();
    for (const t of tools) {
      const ui = (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui;
      const widget = LINKED[t.name as keyof typeof LINKED];
      if (widget) {
        expect(ui?.resourceUri, t.name).toBe(WIDGETS[widget].uri);
        // The older spelling of the same standard key, for hosts that still read it.
        expect((t._meta as Record<string, unknown>)["ui/resourceUri"], t.name).toBe(WIDGETS[widget].uri);
      } else {
        expect(ui, t.name).toBeUndefined();
      }
    }
  });

  it("the descriptions say which screen each tool shows, so the model can pick", async () => {
    const { tools } = await asAyaan.listTools();
    const describe = (name: string) => tools.find((t) => t.name === name)!.description!;
    expect(describe("list_orders")).toMatch(/TABLE/);
    expect(describe("get_sales_summary")).toMatch(/CHART/);
    expect(describe("open_order_form")).toMatch(/FORM/);
    // Step 19: the three screens the dashboard adds, and the forecast's honesty.
    expect(describe("answer_business_question")).toMatch(/TABLE/);
    expect(describe("get_dashboard_overview")).toMatch(/KPI CARDS/);
    expect(describe("get_sales_forecast")).toMatch(/not a promise/);
    expect(describe("get_my_workspace_status")).toMatch(/KPI CARDS/);
    expect(describe("get_my_plan")).toMatch(/KPI CARDS/);
    // The chart tool sends list questions to the table tool, and create_order points to the form.
    expect(describe("get_sales_summary")).toContain("list_orders");
    expect(describe("create_order")).toContain("open_order_form");
  });

  it("lists every page with the MCP Apps mime type, and declares no outside domain", async () => {
    const { resources } = await asAyaan.listResources();
    for (const { uri, title } of Object.values(WIDGETS)) {
      const r = resources.find((x) => x.uri === uri);
      expect(r, uri).toBeDefined();
      expect(r!.mimeType).toBe(MIME);
      expect(r!.title).toBe(title);
      expect((r!._meta as { ui: { csp: Record<string, string[]> } }).ui.csp).toEqual({ connectDomains: [], resourceDomains: [] });
    }
  });
});

describe("the ui:// pages", () => {
  it("are self-contained React pages: inline script and CSS, nothing loaded from outside", async () => {
    for (const [name, { uri }] of Object.entries(WIDGETS)) {
      const { contents } = await asAyaan.readResource({ uri });
      expect(contents).toHaveLength(1);
      const page = contents[0] as { uri: string; mimeType: string; text: string };
      expect(page.mimeType).toBe(MIME);
      expect(page.text).toContain(`data-widget="${name}"`);
      expect(page.text).toMatch(/^<!doctype html>/);
      expect(page.text).not.toMatch(/<script[^>]+src=/i);
      expect(page.text).not.toMatch(/<link[^>]+href=/i);
      expect(page.text).not.toMatch(/(src|href)\s*=\s*["']https?:/i); // no CDN or outside file
      expect(page.text.length).toBeLessThan(1_200_000);
    }
  });

  it("are the same for every company: no data is baked into them", async () => {
    for (const { uri } of Object.values(WIDGETS)) {
      const a = (await asAyaan.readResource({ uri })).contents[0] as { text: string };
      const b = (await asBano.readResource({ uri })).contents[0] as { text: string };
      expect(a.text).toBe(b.text);
    }
  });
});

describe("every widget tool still answers in words (hosts without widgets)", () => {
  it.each([
    ["list_orders", { limit: 5 }],
    ["get_sales_summary", { group_by: "month", from: "2025-01-01", to: "2026-12-31" }],
    ["open_order_form", {}],
  ] as const)("%s returns a text summary AND structured data", async (name, args) => {
    const r = await asAyaan.callTool({ name, arguments: args });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r).length).toBeGreaterThan(40);
    expect(r.structuredContent).toBeDefined();
  });
});

describe("open_order_form", () => {
  it("offers this company's customers and products, with list prices, alphabetical", async () => {
    const r = await asAyaan.callTool({ name: "open_order_form", arguments: {} });
    const form = r.structuredContent as { customers: Array<{ name: string; city: string }>; products: Array<{ name: string; list_price: number }>; truncated: boolean };
    expect(form.customers.length).toBeGreaterThan(0);
    expect(form.products.length).toBeGreaterThan(0);
    expect(form.truncated).toBe(false);
    expect(form.customers.map((c) => c.name)).toEqual([...form.customers.map((c) => c.name)].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
    for (const p of form.products) expect(p.list_price).toBeGreaterThanOrEqual(0);
    // The text names them too, for a host that shows no form.
    expect(text(r)).toContain(form.customers[0]!.name);
    expect(text(r)).toContain("nothing is saved until then");
  });

  it("an empty company gets an empty form and a clear sentence, not an error", async () => {
    const r = await asBano.callTool({ name: "open_order_form", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toEqual({ customers: [], products: [], truncated: false });
    expect(text(r)).toContain("no customers or no products");
  });

  it("is read-only and takes no input at all (no company or user id can be passed)", async () => {
    const { tools } = await asAyaan.listTools();
    const t = tools.find((x) => x.name === "open_order_form")!;
    expect(t.annotations?.readOnlyHint).toBe(true);
    expect(Object.keys((t.inputSchema.properties ?? {}) as object)).toEqual([]);
    const r = await asAyaan.callTool({ name: "open_order_form", arguments: { org_id: "someone-else" } });
    expect(r.isError).toBe(true);
  });

  it("what the form sends, create_order accepts: the form's first customer and product make a real order", async () => {
    const form = (await asAyaan.callTool({ name: "open_order_form", arguments: {} })).structuredContent as {
      customers: Array<{ name: string }>;
      products: Array<{ name: string; list_price: number }>;
    };
    const product = form.products[0]!;
    const r = await asAyaan.callTool({ name: "create_order", arguments: { customer: form.customers[0]!.name, items: [{ product: product.name, quantity: 3 }] } });
    expect(r.isError, text(r)).toBeFalsy();
    // The server priced it, and the form's estimate agrees.
    expect((r.structuredContent as { total: number }).total).toBe(estimateTotal([{ product: product.name, quantity: 3 }], new Map([[product.name, product.list_price]])));
  });
});

describe("widget helpers (widgets/shared/format.ts)", () => {
  it("turns each grouping's rows into bars with the right label and detail", () => {
    const period = { from: "2026-01-01", to: "2026-03-31" };
    const totals = { orders: 3, revenue: 600 };
    expect(chartBars({ group_by: "month", period, totals, rows: [{ month: "2026-01", orders: 2, revenue: 400 }] })).toEqual([{ label: "2026-01", value: 400, detail: "2 orders" }]);
    expect(chartBars({ group_by: "product", period, totals, rows: [{ product: "Tea", category: "Drinks", units_sold: 7, revenue: 300 }] })).toEqual([
      { label: "Tea", value: 300, detail: "7 units, Drinks" },
    ]);
    expect(chartBars({ group_by: "customer", period, totals, rows: [{ customer: "City Mart", city: "Lahore", orders: 1, revenue: 200 }] })).toEqual([
      { label: "City Mart", value: 200, detail: "1 orders, Lahore" },
    ]);
    // A row without a usable revenue or label is skipped, not drawn as 0.
    expect(chartBars({ group_by: "month", period, totals, rows: [{ month: "2026-02", revenue: "n/a" }, { revenue: 5 }] })).toEqual([]);
  });

  it("rounds the axis up to 1, 2 or 5 times a power of ten", () => {
    expect([niceMax(0), niceMax(7), niceMax(12), niceMax(180), niceMax(4_100_000)]).toEqual([1, 10, 20, 200, 5_000_000]);
  });

  it("formats rupees", () => {
    expect(pkr(1234567.4)).toBe("PKR 1,234,567");
    expect([pkrShort(950), pkrShort(12_500), pkrShort(3_000_000)]).toEqual(["950", "12.5K", "3M"]);
  });

  it("estimates an order from list prices, ignoring unknown products and bad quantities", () => {
    const prices = new Map([["Tea", 250.5], ["Sugar", 180]]);
    expect(estimateTotal([{ product: "Tea", quantity: 2 }, { product: "Sugar", quantity: 1 }, { product: "Nope", quantity: 9 }, { product: "Tea", quantity: 0 }], prices)).toBe(681);
  });
});

describe("TaskStatus progress (step 14): real stages, never a timer", () => {
  const base = { from_month: "2025-07", to_month: "2026-06", as_of: "2026-11-30" };
  it("counts months from the Workflow step the report is on, and caps a period still in progress at as_of", () => {
    expect(reportProgress({ ...base, state: "running", current_step: "check the starter" })).toEqual({ done: 0, total: 12, label: "check the starter" });
    expect(reportProgress({ ...base, state: "running", current_step: "read 2025-11" })).toEqual({ done: 5, total: 12, label: "Reading 2025-11 (5 of 12 months)" });
    expect(reportProgress({ ...base, state: "awaiting_approval", current_step: "waiting for approval" })).toMatchObject({ done: 12, total: 12 });
    expect(reportProgress({ from_month: "2026-01", to_month: "2026-12", as_of: "2026-11-30", state: "running", current_step: "read 2026-11" })).toMatchObject({ done: 11, total: 11 });
    expect(reportProgress({ ...base, state: "awaiting_confirmation", current_step: "waiting for your confirmation" })).toMatchObject({ done: 0, label: "Waiting for your confirmation" });
  });
});

describe("the widget library (step 20): KPI cards, data table and the projected chart", () => {
  it("a forecast adds dashed bars after the real months, and a result without one is unchanged", () => {
    const period = { from: "2026-01-01", to: "2026-02-28" };
    const totals = { orders: 3, revenue: 700 };
    const base = { group_by: "month", period, totals, rows: [{ month: "2026-02", orders: 3, revenue: 700 }] };
    expect(chartBars({ ...base, projection: [{ month: "2026-03", revenue: 750 }, { month: "2026-04", revenue: Number.NaN }] })).toEqual([
      { label: "2026-02", value: 700, detail: "3 orders" },
      { label: "2026-03", value: 750, detail: "projected", projected: true },
    ]);
    expect(chartBars(base).some((b) => b.projected)).toBe(false);
  });

  it("formatCell shows money, counts and dates by column kind, and a dash for anything unusable", () => {
    expect(formatCell(12500.4, "pkr")).toBe("PKR 12,500");
    expect(formatCell("1234", "number")).toBe("1,234");
    expect(formatCell("2026-11-28", "date")).toBe("2026-11-28");
    expect(formatCell("<b>Tea</b>", "text")).toBe("<b>Tea</b>"); // text stays text: React escapes it
    expect(formatCell(null, "pkr")).toBe("-");
    expect(formatCell("n/a", "number")).toBe("-");
  });

  it("kpiValue and changeLabel never print NaN or a made-up change", () => {
    expect(kpiValue({ value: 1_250_000, unit: "pkr" })).toBe("PKR 1,250,000");
    expect(kpiValue({ value: 42, unit: "count" })).toBe("42");
    expect(kpiValue({ value: "Black tea 950g", unit: "text" })).toBe("Black tea 950g");
    expect(changeLabel(12.46)).toEqual({ text: "+12.5% vs the period before", tone: "up" });
    expect(changeLabel(-3)).toEqual({ text: "-3% vs the period before", tone: "down" });
    expect(changeLabel(0)).toEqual({ text: "No change vs the period before", tone: "flat" });
    expect(changeLabel(null).tone).toBe("none");
    expect(changeLabel(Number.POSITIVE_INFINITY).tone).toBe("none");
  });

  it("every widget has a 'use' sentence the model can read to pick between them", () => {
    for (const [name, w] of Object.entries(WIDGETS)) expect(w.use.length, name).toBeGreaterThan(30);
  });
});

describe("the dashboard tools (step 19), through the real server", () => {
  const YEARS = { from: "2025-01-01", to: "2026-12-31" };

  it("get_dashboard_overview returns KPI cards for the caller's company, with the change against the period before", async () => {
    const r = await asAyaan.callTool({ name: "get_dashboard_overview", arguments: YEARS });
    expect(r.isError, text(r)).toBeFalsy();
    const cards = (r.structuredContent as { cards: Array<{ label: string; unit: string; change_pct?: number | null }> }).cards;
    expect(cards.map((c) => c.label)).toEqual(expect.arrayContaining(["Revenue", "Orders", "Average order", "Largest order", "Best product", "Best customer"]));
    expect(cards.find((c) => c.label === "Revenue")!.change_pct).not.toBeUndefined();
    expect(text(r)).toContain("Revenue");
  });

  it("an empty company gets cards of zero and a plain sentence, not an error", async () => {
    const r = await asBano.callTool({ name: "get_dashboard_overview", arguments: YEARS });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).toContain("No sales");
    expect((r.structuredContent as { cards: Array<{ label: string; value: unknown }> }).cards.find((c) => c.label === "Orders")!.value).toBe(0);
  });

  it("get_sales_forecast projects months after the period and says what it is; an empty company is told why not", async () => {
    const r = await asAyaan.callTool({ name: "get_sales_forecast", arguments: { ...YEARS, months_ahead: 2 } });
    expect(r.isError, text(r)).toBeFalsy();
    const out = r.structuredContent as { projection: Array<{ month: string; revenue: number }> };
    expect(out.projection.map((p) => p.month)).toEqual(["2027-01", "2027-02"]);
    expect(out.projection.every((p) => p.revenue >= 0)).toBe(true);
    expect(text(r)).toContain("not a promise");

    const empty = await asBano.callTool({ name: "get_sales_forecast", arguments: YEARS });
    expect(empty.isError).toBe(true);
    expect(text(empty)).toMatch(/at least 3 months/);
  });

  it("get_my_workspace_status shows the caller's own draft and imports (none yet for a new user)", async () => {
    const r = await asBano.callTool({ name: "get_my_workspace_status", arguments: {} });
    expect(r.isError, text(r)).toBeFalsy();
    const cards = (r.structuredContent as { cards: Array<{ label: string; value: unknown }> }).cards;
    expect(cards.find((c) => c.label === "Draft order lines")!.value).toBe(0);
    expect(cards.find((c) => c.label === "Latest import")!.value).toBe("none yet");
  });

  it("get_my_plan returns this company's plan and quota as cards and text", async () => {
    const r = await asBano.callTool({ name: "get_my_plan", arguments: {} });
    expect(r.isError, text(r)).toBeFalsy();
    const result = r.structuredContent as { plan: string; monthly_limit: number; used: number; remaining: number; cards: Array<{ label: string }> };
    expect(result).toMatchObject({ plan: "free", monthly_limit: 500, used: expect.any(Number), remaining: expect.any(Number) });
    expect(result.cards.map((card) => card.label)).toEqual(["Plan", "Requests used", "Monthly limit"]);
    expect(text(r)).toContain("Free plan");
  });

  it("answer_business_question now carries typed columns for the data table", async () => {
    const r = await asAyaan.callTool({ name: "answer_business_question", arguments: { question: "top_products", ...YEARS, limit: 3 } });
    expect(r.isError, text(r)).toBeFalsy();
    const out = r.structuredContent as { columns: Array<{ key: string; kind: string }>; rows: unknown[] };
    expect(out.columns.find((c) => c.key === "revenue")!.kind).toBe("pkr");
    expect(out.columns.find((c) => c.key === "product")!.kind).toBe("text");
    expect(out.rows.length).toBeLessThanOrEqual(3);
  });
});
