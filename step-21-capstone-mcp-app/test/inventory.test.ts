/**
 * The inventory tools against the real Neon dev branch: what they return,
 * the rules they keep (stock never below zero, one status change at a time,
 * the approval limit), and who may do what.
 *
 * The cast: Maha manages a company (Better Auth "admin"); Sami is its staff
 * ("member"). The fixture stock is in test/neon.ts: RICE-5K has 10 (low, reorder
 * at 20), OIL-1L 100, PAINT-W4 0 (out), BRUSH-2 40.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE, dropCompany } from "./neon";
import { data, newCompany, text, type Person, type TestCompany } from "./inventory-helpers";

// Each call is a round trip to the real Neon branch (1 to 3 seconds), and the order tests make a dozen in a row.
vi.setConfig({ testTimeout: 120_000 });

let co: TestCompany;
let maha: Person;
let sami: Person;

beforeAll(async () => {
  co = await newCompany("Maha");
  maha = co.manager;
  sami = await co.addStaff("Sami");
}, 120_000);
afterAll(() => dropCompany(co.orgId));

type StockPage = { rows: Array<{ sku: string; on_hand: number; on_order: number; status: string }>; matching: number; next_cursor: string | null; currency?: string };
const skus = (r: StockPage) => r.rows.map((x) => x.sku).sort();

describe("the tool list", () => {
  it("has the eleven core tools, each with clear annotations", async () => {
    const { tools } = await maha.client.listTools();
    const names = tools.map((t) => t.name);
    for (const core of ["find_products", "get_stock_levels", "list_low_stock", "list_suppliers", "get_inventory_overview", "record_stock_movement", "create_purchase_order", "submit_purchase_order", "approve_purchase_order", "receive_delivery", "cancel_purchase_order"]) {
      expect(names, core).toContain(core);
    }
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, `${t.name} readOnlyHint`).toBeTypeOf("boolean");
      expect(t.annotations?.destructiveHint, `${t.name} destructiveHint`).toBeTypeOf("boolean");
      expect(t.outputSchema, `${t.name} has an output schema`).toBeDefined();
    }
  });

  it("marks only the cancel (and remove_member) as destructive, and every read as read-only", async () => {
    const { tools } = await maha.client.listTools();
    expect(tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort()).toEqual(["cancel_purchase_order", "remove_member"]);
    for (const name of ["find_products", "get_stock_levels", "list_low_stock", "list_suppliers", "get_inventory_overview", "get_purchase_order", "list_purchase_orders"]) {
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(true);
    }
  });
});

describe("reading stock", () => {
  it("get_stock_levels lists every product with its status", async () => {
    const r = data<StockPage>(await sami.client.callTool({ name: "get_stock_levels", arguments: {} }));
    expect(r.matching).toBe(4);
    expect(r.rows.find((x) => x.sku === "RICE-5K")).toMatchObject({ on_hand: 10, status: "low" });
    expect(r.rows.find((x) => x.sku === "PAINT-W4")).toMatchObject({ on_hand: 0, status: "out" });
    expect(r.rows.find((x) => x.sku === "OIL-1L")).toMatchObject({ on_hand: 100, status: "ok" });
  });

  it("list_low_stock returns exactly the products at or below their reorder point", async () => {
    const r = data<StockPage>(await sami.client.callTool({ name: "list_low_stock", arguments: {} }));
    expect(skus(r)).toEqual([...FIXTURE.needReorder].sort());
  });

  it("find_products matches part of a name or SKU, and a % or _ is just a character", async () => {
    const byName = data<StockPage>(await sami.client.callTool({ name: "find_products", arguments: { query: "rice" } }));
    expect(skus(byName)).toEqual(["RICE-5K"]);
    const bySku = data<StockPage>(await sami.client.callTool({ name: "find_products", arguments: { query: "brush-2" } }));
    expect(skus(bySku)).toEqual(["BRUSH-2"]);
    for (const wildcard of ["%", "_", "r_ce"]) {
      const r = await sami.client.callTool({ name: "find_products", arguments: { query: wildcard } });
      expect(data<StockPage>(r).matching, wildcard).toBe(0);
    }
  });

  it("filters by supplier, and pages with a sealed cursor to the end", async () => {
    const filtered = data<StockPage>(await sami.client.callTool({ name: "get_stock_levels", arguments: { supplier: "paints" } }));
    expect(skus(filtered)).toEqual(["BRUSH-2", "PAINT-W4"]);

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const r: StockPage = data<StockPage>(await sami.client.callTool({ name: "get_stock_levels", arguments: { limit: 3, ...(cursor ? { cursor } : {}) } }));
      seen.push(...r.rows.map((x) => x.sku));
      cursor = r.next_cursor;
      if (!cursor) break;
    }
    expect(seen.sort()).toEqual(Object.keys(FIXTURE.products).sort());
  });

  it("a cursor that was edited is refused with a message that says what to do", async () => {
    const r = await sami.client.callTool({ name: "get_stock_levels", arguments: { cursor: "AAAA.BBBB" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("cursor isn't valid");
  });

  it("get_inventory_overview adds up to the fixture", async () => {
    const r = data<{ cards: Array<{ label: string; value: number }> }>(await sami.client.callTool({ name: "get_inventory_overview", arguments: {} }));
    const card = (label: string) => r.cards.find((c) => c.label === label)?.value;
    expect(card("Products")).toBe(4);
    expect(card("Low on stock")).toBe(1);
    expect(card("Out of stock")).toBe(1);
    expect(card("Stock value")).toBe(10 * 1500 + 100 * 450 + 40 * 250);
  });

  it("list_suppliers shows lead times and how many products are low", async () => {
    const r = data<{ suppliers: Array<{ name: string; lead_time_days: number; products: number; low_products: number }> }>(await sami.client.callTool({ name: "list_suppliers", arguments: {} }));
    expect(r.suppliers.find((s) => s.name === "Al-Noor Foods")).toMatchObject({ lead_time_days: 5, products: 2, low_products: 1 });
    expect(r.suppliers.find((s) => s.name === "Karachi Paints")).toMatchObject({ lead_time_days: 10, products: 2, low_products: 1 });
  });
});

describe("record_stock_movement keeps the ledger honest", () => {
  const move = (client: Person["client"], args: Record<string, unknown>) => client.callTool({ name: "record_stock_movement", arguments: args });
  const onHand = async (sku: string) => data<StockPage>(await maha.client.callTool({ name: "find_products", arguments: { query: sku } })).rows[0]!.on_hand;

  it("a sale takes stock out, a receipt puts it back, and the result shows before and after", async () => {
    const sold = await move(sami.client, { sku: "brush-2", reason: "sale", quantity: 5 });
    expect(data(sold)).toMatchObject({ sku: "BRUSH-2", on_hand_before: 40, on_hand_after: 35, duplicate: false });
    const back = await move(sami.client, { sku: "BRUSH-2", reason: "return", quantity: 5 });
    expect(data(back)).toMatchObject({ on_hand_before: 35, on_hand_after: 40 });
  });

  it("refuses to take out more than is on hand, says how many there are, and records nothing", async () => {
    const r = await move(sami.client, { sku: "RICE-5K", reason: "sale", quantity: 11 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Only 10");
    expect(await onHand("RICE-5K")).toBe(10);
  });

  it("a stock count records the DIFFERENCE, so the level equals what was counted", async () => {
    const r = await move(sami.client, { sku: "OIL-1L", reason: "count", quantity: 92 });
    expect(data(r)).toMatchObject({ quantity: -8, on_hand_after: 92 });
    expect((await move(sami.client, { sku: "OIL-1L", reason: "count", quantity: 92 })).isError).toBe(true); // nothing to record
  });

  it("a retry with the same request_key records once", async () => {
    const request_key = `retry-${crypto.randomUUID()}`;
    const first = await move(sami.client, { sku: "OIL-1L", reason: "sale", quantity: 2, request_key });
    const second = await move(sami.client, { sku: "OIL-1L", reason: "sale", quantity: 2, request_key });
    expect(data(first)).toMatchObject({ duplicate: false });
    expect(data(second)).toMatchObject({ duplicate: true });
    expect(await onHand("OIL-1L")).toBe(90);
  });

  it("two scans at the same moment can't take the last units twice (stock never goes below zero)", async () => {
    // PAINT-W4 starts at 0: receive 6, then two clerks each try to sell 4.
    await move(maha.client, { sku: "PAINT-W4", reason: "receipt", quantity: 6 });
    const [a, b] = await Promise.all([move(sami.client, { sku: "PAINT-W4", reason: "sale", quantity: 4 }), move(maha.client, { sku: "PAINT-W4", reason: "sale", quantity: 4 })]);
    expect([a.isError, b.isError].filter(Boolean)).toHaveLength(1);
    expect(await onHand("PAINT-W4")).toBe(2);
  });

  it("rejects bad input before touching the database: a zero or fractional quantity, an unknown SKU, an odd reason", async () => {
    expect((await move(sami.client, { sku: "RICE-5K", reason: "sale", quantity: 0 })).isError).toBe(true);
    expect((await move(sami.client, { sku: "RICE-5K", reason: "sale", quantity: 1.5 })).isError).toBe(true);
    expect((await move(sami.client, { sku: "RICE-5K", reason: "gift", quantity: 1 })).isError).toBe(true);
    const unknown = await move(sami.client, { sku: "NOPE-1", reason: "sale", quantity: 1 });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toContain("find_products");
  });
});

describe("purchase orders: the lifecycle and who may do what", () => {
  const call = (client: Person["client"], name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  const order = (r: Awaited<ReturnType<typeof call>>) => data<{ order: { ref: string; status: string; total: number; lines: Array<{ sku: string; quantity: number; received_quantity: number }> } }>(r).order;
  const rice100 = [{ sku: "RICE-5K", quantity: 100 }, { sku: "OIL-1L", quantity: 20 }]; // 100*1500 + 20*450 = 159,000

  it("creates a draft at today's costs, for one supplier only", async () => {
    const r = await call(sami.client, "create_purchase_order", { lines: rice100, notes: "weekly top-up" });
    expect(r.isError, text(r)).toBeFalsy();
    expect(order(r)).toMatchObject({ status: "draft", total: 159_000 });
    expect(order(r).ref).toMatch(/^PO-\d{5}$/);

    const mixed = await call(sami.client, "create_purchase_order", { lines: [{ sku: "RICE-5K", quantity: 1 }, { sku: "BRUSH-2", quantity: 1 }] });
    expect(mixed.isError).toBe(true);
    expect(text(mixed)).toContain("different suppliers");
    expect((await call(sami.client, "create_purchase_order", { lines: [{ sku: "NOPE-1", quantity: 1 }] })).isError).toBe(true);
    expect((await call(sami.client, "create_purchase_order", { lines: [{ sku: "RICE-5K", quantity: 1 }, { sku: "rice-5k", quantity: 2 }] })).isError).toBe(true);
  });

  it("list_low_stock shows what is on order once a PO is submitted", async () => {
    const po = order(await call(sami.client, "create_purchase_order", { lines: [{ sku: "RICE-5K", quantity: 40 }] }));
    await call(sami.client, "submit_purchase_order", { ref: po.ref });
    const low = data<StockPage>(await call(sami.client, "list_low_stock"));
    expect(low.rows.find((x) => x.sku === "RICE-5K")!.on_order).toBeGreaterThanOrEqual(40);
  });

  it("walks draft → submitted → approved → received, and only forwards", async () => {
    // A manager needs no limit: raise, submit, approve, receive.
    const po = order(await call(maha.client, "create_purchase_order", { lines: [{ sku: "BRUSH-2", quantity: 30 }, { sku: "PAINT-W4", quantity: 10 }] })); // 30*250 + 10*3200 = 39,500
    expect((await call(maha.client, "approve_purchase_order", { ref: po.ref })).isError).toBe(true); // a draft can't be approved
    expect((await call(maha.client, "receive_delivery", { ref: po.ref })).isError).toBe(true); // nor received

    expect(order(await call(maha.client, "submit_purchase_order", { ref: po.ref })).status).toBe("submitted");
    expect((await call(maha.client, "submit_purchase_order", { ref: po.ref })).isError).toBe(true); // not twice

    expect(order(await call(maha.client, "approve_purchase_order", { ref: po.ref })).status).toBe("approved");

    // A partial delivery: stock goes up, the order stays approved.
    const before = data<StockPage>(await call(maha.client, "find_products", { query: "BRUSH-2" })).rows[0]!.on_hand;
    const partial = await call(maha.client, "receive_delivery", { ref: po.ref, lines: [{ sku: "BRUSH-2", quantity: 10 }] });
    expect(partial.isError, text(partial)).toBeFalsy();
    expect(data<{ complete: boolean }>(partial).complete).toBe(false);
    expect(data<StockPage>(await call(maha.client, "find_products", { query: "BRUSH-2" })).rows[0]!.on_hand).toBe(before + 10);

    // More than is outstanding is refused; the rest completes the order.
    expect((await call(maha.client, "receive_delivery", { ref: po.ref, lines: [{ sku: "BRUSH-2", quantity: 21 }] })).isError).toBe(true);
    const rest = await call(maha.client, "receive_delivery", { ref: po.ref });
    expect(data<{ complete: boolean }>(rest).complete).toBe(true);
    expect(order(rest).status).toBe("received");
    expect(data<StockPage>(await call(maha.client, "find_products", { query: "BRUSH-2" })).rows[0]!.on_hand).toBe(before + 30);

    // A received order is finished: it can't be received again or cancelled.
    expect((await call(maha.client, "receive_delivery", { ref: po.ref })).isError).toBe(true);
    expect((await call(maha.client, "cancel_purchase_order", { ref: po.ref })).isError).toBe(true);
  });

  it("only the author or a manager submits; a bad reference is a clear error", async () => {
    const po = order(await call(maha.client, "create_purchase_order", { lines: [{ sku: "OIL-1L", quantity: 5 }] }));
    const other = await co.addStaff("Tahir");
    const r = await call(other.client, "submit_purchase_order", { ref: po.ref });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("someone else");
    const bad = await call(sami.client, "get_purchase_order", { ref: "banana" });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("PO-00042");
    expect(text(await call(sami.client, "get_purchase_order", { ref: "PO-99999" }))).toContain("No purchase order");
  });

  it("the approval limit: with none set a manager approves everything; below the limit staff approve their own; at or above it they can't", async () => {
    const small = order(await call(sami.client, "create_purchase_order", { lines: [{ sku: "OIL-1L", quantity: 10 }] })); // 4,500
    await call(sami.client, "submit_purchase_order", { ref: small.ref });

    // No settings yet, so no limit: staff are refused and told a manager must approve.
    const noLimit = await call(sami.client, "approve_purchase_order", { ref: small.ref });
    expect(noLimit.isError).toBe(true);
    expect(text(noLimit)).toMatch(/^Forbidden/);

    // Only a manager can set the limit.
    expect(text(await call(sami.client, "update_company_settings", { currency: "PKR", approval_limit: 50_000 }))).toMatch(/^Forbidden/);
    const saved = await call(maha.client, "update_company_settings", { currency: "PKR", approval_limit: 50_000 });
    expect(saved.isError, text(saved)).toBeFalsy();

    expect(order(await call(sami.client, "approve_purchase_order", { ref: small.ref })).status).toBe("approved"); // 4,500 < 50,000, and her own

    const big = order(await call(sami.client, "create_purchase_order", { lines: [{ sku: "RICE-5K", quantity: 100 }] })); // 150,000
    await call(sami.client, "submit_purchase_order", { ref: big.ref });
    const refused = await call(sami.client, "approve_purchase_order", { ref: big.ref });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("manager");
    expect(order(await call(maha.client, "approve_purchase_order", { ref: big.ref })).status).toBe("approved");

    // Staff can't approve someone else's order, however small.
    const mine = order(await call(maha.client, "create_purchase_order", { lines: [{ sku: "OIL-1L", quantity: 1 }] }));
    await call(maha.client, "submit_purchase_order", { ref: mine.ref });
    expect((await call(sami.client, "approve_purchase_order", { ref: mine.ref })).isError).toBe(true);
  });

  it("list_purchase_orders filters by status and pages; get_purchase_order shows the lines", async () => {
    const all = data<{ orders: Array<{ ref: string; status: string }>; matching: number }>(await call(sami.client, "list_purchase_orders", { limit: 2 }));
    expect(all.orders).toHaveLength(2);
    expect(all.matching).toBeGreaterThan(2);
    const approved = data<{ orders: Array<{ status: string }> }>(await call(sami.client, "list_purchase_orders", { status: "approved" }));
    expect(approved.orders.length).toBeGreaterThan(0);
    expect(approved.orders.every((o) => o.status === "approved")).toBe(true);
    const one = await call(sami.client, "get_purchase_order", { ref: all.orders[0]!.ref });
    expect(order(one).lines.length).toBeGreaterThan(0);
  });
});

describe("company settings", () => {
  it("everyone reads them; a currency outside the list is rejected; an empty change is rejected", async () => {
    const read = data<{ settings: { currency: string; approval_limit: number } | null }>(await sami.client.callTool({ name: "get_company_settings", arguments: {} }));
    expect(read.settings).toMatchObject({ currency: "PKR", approval_limit: 50_000 });
    expect((await maha.client.callTool({ name: "update_company_settings", arguments: { currency: "XYZ" } })).isError).toBe(true);
    expect((await maha.client.callTool({ name: "update_company_settings", arguments: {} })).isError).toBe(true);
    expect((await maha.client.callTool({ name: "update_company_settings", arguments: { approval_limit: -5 } })).isError).toBe(true);
  });
});
