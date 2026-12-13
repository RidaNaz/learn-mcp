/**
 * The four inventory screens: every one is a ui:// resource, the right tools
 * point at them, what the tools return fits the screen's schema, and the
 * screens' own logic (the reorder form's lines) is checked as plain code.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WIDGETS } from "../src/widget-page";
import { kpiCards, purchaseOrderCard, stockPage } from "../src/widget-data";
import { PO_LABEL, STATUS_LABEL, orderLines } from "../widgets/shared/format";
import { dropCompany } from "./neon";
import { data, newCompany, type TestCompany } from "./inventory-helpers";

vi.setConfig({ testTimeout: 120_000 });

let co: TestCompany;
beforeAll(async () => {
  co = await newCompany("Wafa");
}, 120_000);
afterAll(() => dropCompany(co.orgId));

describe("the screens are resources", () => {
  it("lists exactly the four inventory screens, and each page loads and mounts its own widget", async () => {
    expect(Object.keys(WIDGETS).sort()).toEqual(["kpi-cards", "purchase-order-card", "reorder-form", "stock-table"]);
    const { resources } = await co.manager.client.listResources();
    for (const w of Object.values(WIDGETS)) {
      expect(resources.map((r) => r.uri)).toContain(w.uri);
      const page = await co.manager.client.readResource({ uri: w.uri });
      const html = (page.contents[0] as { text: string }).text;
      expect(html).toContain('data-widget="');
      expect(html).not.toMatch(/https?:\/\/[^"' ]+\.(js|css)/); // nothing loaded from outside
    }
  });

  it("each screen tool names its screen, and every screen is used by some tool", async () => {
    const { tools } = await co.manager.client.listTools();
    const uriOf = (name: string) => (tools.find((t) => t.name === name)?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri;
    expect(uriOf("get_stock_levels")).toBe(WIDGETS["stock-table"].uri);
    expect(uriOf("find_products")).toBe(WIDGETS["stock-table"].uri);
    expect(uriOf("list_low_stock")).toBe(WIDGETS["reorder-form"].uri);
    expect(uriOf("get_inventory_overview")).toBe(WIDGETS["kpi-cards"].uri);
    for (const t of ["create_purchase_order", "submit_purchase_order", "approve_purchase_order", "receive_delivery", "get_purchase_order"]) expect(uriOf(t), t).toBe(WIDGETS["purchase-order-card"].uri);
    const used = new Set(tools.map((t) => (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).filter(Boolean));
    for (const w of Object.values(WIDGETS)) expect(used.has(w.uri), w.uri).toBe(true);
  });
});

describe("what a tool returns fits its screen", () => {
  it("stock and low-stock results parse as the stock page, and name their own tool for 'Show more'", async () => {
    for (const name of ["get_stock_levels", "list_low_stock", "find_products"]) {
      const r = await co.manager.client.callTool({ name, arguments: name === "find_products" ? { query: "oil" } : {} });
      const page = stockPage.parse(data(r));
      expect(page.tool).toBe(name);
    }
  });

  it("the overview parses as KPI cards, and an order as the order card", async () => {
    kpiCards.parse(data(await co.manager.client.callTool({ name: "get_inventory_overview", arguments: {} })));
    const made = await co.manager.client.callTool({ name: "create_purchase_order", arguments: { lines: [{ sku: "OIL-1L", quantity: 2 }] } });
    expect(purchaseOrderCard.parse(data(made)).order.status).toBe("draft");
  });
});

describe("the screens' own logic", () => {
  const rows = [{ sku: "A" }, { sku: "B" }, { sku: "C" }, { sku: "D" }];
  it("the reorder form orders only ticked rows with a whole quantity from 1 to 100,000", () => {
    const picked = { A: true, B: true, C: false, D: true };
    const qty = { A: "50", B: "0", C: "10", D: "2.5" };
    expect(orderLines(rows, picked, qty)).toEqual([{ sku: "A", quantity: 50 }]);
    expect(orderLines(rows, { A: true }, { A: "100001" })).toEqual([]);
    expect(orderLines(rows, { A: true }, { A: "abc" })).toEqual([]);
  });

  it("every status has words, so colour never carries the meaning alone", () => {
    expect(Object.keys(STATUS_LABEL).sort()).toEqual(["low", "ok", "out"]);
    expect(Object.keys(PO_LABEL).sort()).toEqual(["approved", "cancelled", "draft", "received", "submitted"]);
  });
});
