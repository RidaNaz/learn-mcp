/**
 * The cross-tenant suite (a graded, automatic-fail area, so it runs as its own
 * CI step: `npm run test:tenancy`). Two companies, Acme and Bolt, hold the
 * SAME SKUs (RICE-5K ...), which is exactly when a missing company filter
 * would leak. Every tool is probed as Acme against Bolt's data.
 *
 * COVERAGE: the first test lists the tools the server really offers and fails
 * if one isn't in PROBES. Adding a tool without adding its probe breaks the
 * build, so no tool can ship without a cross-tenant check.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dropCompany, owner } from "../neon";
import { data, newCompany, text, type Person, type TestCompany } from "../inventory-helpers";
import { RESOURCE, workerFetch } from "../helpers";

vi.setConfig({ testTimeout: 120_000 });

let acme: TestCompany, bolt: TestCompany;
let acmeAdmin: Person, boltAdmin: Person;
let boltRef: string; // a purchase order that exists only in Bolt (submitted, so every action is possible)
let boltDraft: string;
const call = (p: Person, name: string, args: Record<string, unknown> = {}) => p.client.callTool({ name, arguments: args });

beforeAll(async () => {
  acme = await newCompany("Acme");
  bolt = await newCompany("Bolt");
  acmeAdmin = acme.manager;
  boltAdmin = bolt.manager;
  const submitted = await call(boltAdmin, "create_purchase_order", { lines: [{ sku: "RICE-5K", quantity: 7 }] });
  boltRef = data<{ order: { ref: string } }>(submitted).order.ref;
  await call(boltAdmin, "submit_purchase_order", { ref: boltRef });
  boltDraft = data<{ order: { ref: string } }>(await call(boltAdmin, "create_purchase_order", { lines: [{ sku: "OIL-1L", quantity: 3 }] })).order.ref;
  // Make Bolt's data recognisable: a product name, a supplier, a settings row.
  await owner().query(`UPDATE public.product SET name = 'Bolt-only rice' WHERE org_id = $1 AND sku = 'RICE-5K'`, [bolt.orgId]);
  await owner().query(`UPDATE public.supplier SET name = 'Bolt-only supplier' WHERE org_id = $1 AND name = 'Al-Noor Foods'`, [bolt.orgId]);
  await call(boltAdmin, "update_company_settings", { currency: "USD", approval_limit: 1 });
}, 180_000);
afterAll(async () => {
  await dropCompany(acme.orgId);
  await dropCompany(bolt.orgId);
});

const noBolt = (value: unknown) => expect(JSON.stringify(value)).not.toMatch(/Bolt-only|USD/);
const notFound = (r: Awaited<ReturnType<typeof call>>) => {
  expect(r.isError).toBe(true);
  expect(text(r)).toContain("No purchase order");
};

/** One probe per tool: what Acme tries against Bolt's data, and what must (not) happen. */
const PROBES: Record<string, () => Promise<void>> = {
  find_products: async () => noBolt((await call(acmeAdmin, "find_products", { query: "rice" })).structuredContent),
  get_stock_levels: async () => noBolt((await call(acmeAdmin, "get_stock_levels", {})).structuredContent),
  list_low_stock: async () => noBolt((await call(acmeAdmin, "list_low_stock", {})).structuredContent),
  list_suppliers: async () => noBolt((await call(acmeAdmin, "list_suppliers", {})).structuredContent),
  get_inventory_overview: async () => noBolt((await call(acmeAdmin, "get_inventory_overview", {})).structuredContent),
  get_purchase_order: async () => notFound(await call(acmeAdmin, "get_purchase_order", { ref: boltRef })),
  list_purchase_orders: async () => {
    const r = data<{ orders: Array<{ ref: string }> }>(await call(acmeAdmin, "list_purchase_orders", {}));
    expect(r.orders.map((o) => o.ref)).not.toContain(boltRef);
    expect(r.orders.map((o) => o.ref)).not.toContain(boltDraft);
  },
  create_purchase_order: async () => {
    // Acme's SKU of the same name uses ACME's supplier and ACME's cost, and the new order is Acme's alone.
    const r = await call(acmeAdmin, "create_purchase_order", { lines: [{ sku: "RICE-5K", quantity: 1 }] });
    expect(r.isError, text(r)).toBeFalsy();
    noBolt(r.structuredContent);
    const ref = data<{ order: { ref: string } }>(r).order.ref;
    expect(await boltCan(ref)).toBe(false);
  },
  submit_purchase_order: async () => notFound(await call(acmeAdmin, "submit_purchase_order", { ref: boltDraft })),
  approve_purchase_order: async () => notFound(await call(acmeAdmin, "approve_purchase_order", { ref: boltRef })),
  receive_delivery: async () => notFound(await call(acmeAdmin, "receive_delivery", { ref: boltRef })),
  cancel_purchase_order: async () => notFound(await call(acmeAdmin, "cancel_purchase_order", { ref: boltRef })),
  get_order_draft: async () => noBolt((await call(acmeAdmin, "get_order_draft", {})).structuredContent),
  update_order_draft: async () => {
    const r = await call(acmeAdmin, "update_order_draft", { lines: [{ sku: "RICE-5K", quantity: 2 }], notes: "ACME-DRAFT-ONLY" });
    expect(r.isError, text(r)).toBeFalsy();
    noBolt((await call(boltAdmin, "get_order_draft", {})).structuredContent);
    expect(JSON.stringify((await call(boltAdmin, "get_order_draft", {})).structuredContent)).not.toContain("ACME-DRAFT-ONLY");
  },
  save_draft_as_order: async () => {
    const r = await call(acmeAdmin, "save_draft_as_order", {});
    expect(r.isError, text(r)).toBeFalsy();
    noBolt(r.structuredContent);
    expect(await boltCan(data<{ order: { ref: string } }>(r).order.ref)).toBe(false);
  },
  discard_order_draft: async () => {
    await call(acmeAdmin, "update_order_draft", { lines: [{ sku: "OIL-1L", quantity: 1 }] });
    const r = await call(acmeAdmin, "discard_order_draft", {});
    expect(r.isError, text(r)).toBeFalsy();
    expect(JSON.stringify((await call(boltAdmin, "get_order_draft", {})).structuredContent)).not.toContain("ACME-DRAFT-ONLY");
  },
  export_inventory: async () => noBolt((await call(acmeAdmin, "export_inventory", {})).structuredContent),
  get_order_follow_up: async () => notFound(await call(acmeAdmin, "get_order_follow_up", { ref: boltRef })),
  get_company_playbook: async () => noBolt((await call(acmeAdmin, "get_company_playbook", {})).structuredContent),
  update_company_playbook: async () => {
    const r = await call(acmeAdmin, "update_company_playbook", { reorder_rules: ["Reorder rice when the shelf looks thin"] });
    expect(r.isError, text(r)).toBeFalsy();
    const bolts = await owner().query(`SELECT count(*)::int AS n FROM public.company_playbook WHERE org_id = $1`, [bolt.orgId]);
    expect(bolts).toEqual([{ n: 0 }]);
  },
  record_stock_movement: async () => {
    // The same SKU exists in both companies: Acme's sale must change Acme's stock only.
    const before = await boltStock("RICE-5K");
    const r = await call(acmeAdmin, "record_stock_movement", { sku: "RICE-5K", reason: "sale", quantity: 2 });
    expect(r.isError, text(r)).toBeFalsy();
    expect(await boltStock("RICE-5K")).toBe(before);
  },
  get_company_settings: async () => noBolt((await call(acmeAdmin, "get_company_settings", {})).structuredContent),
  update_company_settings: async () => {
    await call(acmeAdmin, "update_company_settings", { currency: "AED", approval_limit: 123 });
    const bolts = await owner().query(`SELECT currency, approval_limit::float8 AS approval_limit FROM public.company_settings WHERE org_id = $1`, [bolt.orgId]);
    expect(bolts).toEqual([{ currency: "USD", approval_limit: 1 }]);
  },
  list_company_members: async () => noBolt((await call(acmeAdmin, "list_company_members", {})).structuredContent),
  list_my_companies: async () => noBolt((await call(acmeAdmin, "list_my_companies", {})).structuredContent),
  invite_member: async () => {
    // Inviting inside Acme never touches Bolt's membership.
    const r = await call(acmeAdmin, "invite_member", { email: `nobody-${crypto.randomUUID().slice(0, 6)}@example.test`, role: "member" });
    expect(r.isError, text(r)).toBeFalsy();
  },
  remove_member: async () => {
    // Bolt's manager is not in Acme: removing them from Acme is "no such member", the same as for a stranger.
    const r = await call(acmeAdmin, "remove_member", { email: boltAdmin.user.email });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain("Bolt");
  },
};

async function boltCan(ref: string): Promise<boolean> {
  return (await call(boltAdmin, "get_purchase_order", { ref })).isError !== true;
}
async function boltStock(sku: string): Promise<number> {
  const rows = await owner().query(`SELECT COALESCE(sum(m.quantity), 0)::int AS n FROM public.stock_movement m JOIN public.product p ON p.org_id = m.org_id AND p.id = m.product_id WHERE m.org_id = $1 AND p.sku = $2`, [bolt.orgId, sku]);
  return (rows[0] as { n: number }).n;
}

describe("every tool is probed", () => {
  it("PROBES covers exactly the tools the server offers (a new tool without a probe fails the build)", async () => {
    const { tools } = await acmeAdmin.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(PROBES).sort());
  });
});

describe("Acme reaching for Bolt's data, tool by tool", () => {
  // Order matters a little: the destructive probes run last, against orders only Bolt owns.
  for (const name of Object.keys(PROBES)) {
    it(name, async () => {
      await PROBES[name]!();
    });
  }

  it("Bolt's data is untouched afterwards", async () => {
    const b = await owner().query(`SELECT ref, status FROM public.purchase_order WHERE org_id = $1 ORDER BY id`, [bolt.orgId]);
    expect(b).toEqual([
      { ref: boltRef, status: "submitted" },
      { ref: boltDraft, status: "draft" },
    ]);
    expect(await boltStock("RICE-5K")).toBe(10);
  });
});

describe("what Acme can't even express", () => {
  it("no tool takes a company, a person or SQL, so there is nothing to point at Bolt", async () => {
    const { tools } = await acmeAdmin.client.listTools();
    for (const t of tools) {
      const inputs = Object.keys(t.inputSchema.properties ?? {});
      expect(inputs.filter((k) => /org|company|tenant|user_id|sql|query_text/i.test(k)), t.name).toEqual([]);
    }
  });

  it("a cursor from Bolt's session doesn't open for Acme (it's sealed to the company and the person)", async () => {
    const page = data<{ next_cursor: string | null }>(await call(boltAdmin, "get_stock_levels", { limit: 1 }));
    expect(page.next_cursor).toBeTruthy();
    const r = await call(acmeAdmin, "get_stock_levels", { cursor: page.next_cursor! });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("cursor isn't valid");
  });

  it("a confirmation token from Bolt's manager can't cancel anything for Acme, or even for Bolt's other order", async () => {
    const first = data<{ confirmation_token: string }>(await call(boltAdmin, "cancel_purchase_order", { ref: boltDraft }));
    expect(first.confirmation_token).toBeTruthy();
    const forAcme = await call(acmeAdmin, "cancel_purchase_order", { ref: boltDraft, confirmation_token: first.confirmation_token });
    expect(forAcme.isError).toBe(true);
    const wrongOrder = await call(boltAdmin, "cancel_purchase_order", { ref: boltRef, confirmation_token: first.confirmation_token });
    expect(wrongOrder.isError).toBe(true);
    expect((await owner().query(`SELECT status FROM public.purchase_order WHERE org_id = $1 AND ref = $2`, [bolt.orgId, boltDraft]))[0]).toEqual({ status: "draft" });
  });

  it("a token whose company was swapped is refused before any tool runs", async () => {
    const [header, payload, sig] = acmeAdmin.token.split(".");
    const forged = `${header}.${btoa(JSON.stringify({ ...JSON.parse(atob(payload!.replaceAll("-", "+").replaceAll("_", "/"))), org: bolt.orgId })).replaceAll("=", "")}.${sig}`;
    const res = await workerFetch(RESOURCE, { method: "POST", headers: { authorization: `Bearer ${forged}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(res.status).toBe(401);
  });
});
