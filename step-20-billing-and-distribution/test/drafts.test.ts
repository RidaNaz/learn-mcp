/**
 * Step 11: the UserState Durable Object. A draft order built over several
 * tool calls, an exact per-user write rate limit, and the alarm that clears a
 * stale draft. The object is named from the verified company and user only.
 *
 * Each test signs up its OWN user, so each has its own object: rate-limit
 * calls in one test can't use up another test's allowance.
 */
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { DRAFT_TTL_MS, RATE_LIMIT, userStateFor, type UserState } from "../src/user-state";
import { signedInClient, type TestUser } from "./helpers";
import { dropCompany, owner, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
type DraftOut = { draft: { draft_id: string; customer: string | null; lines: Array<{ product: string; quantity: number; list_price?: number }>; estimated_total?: number; expires_at: string } | null };

const companies: string[] = [];
async function seededUser(name: string): Promise<{ client: Client; user: TestUser; orgId: string; stub: DurableObjectStub<UserState> }> {
  const s = await signedInClient(name);
  companies.push(s.orgId);
  await seedCompany(s.orgId);
  return { client: s.client, user: s.user, orgId: s.orgId, stub: userStateFor(env.USER_STATE, { orgId: s.orgId, userId: s.user.userId }) };
}
afterAll(() => Promise.all(companies.map((id) => dropCompany(id))));

const ordersFromDraft = async (orgId: string, draftId: string) =>
  (await owner().query(`SELECT order_ref FROM public.orders WHERE org_id = $1 AND draft_id = $2::uuid`, [orgId, draftId])) as Array<{ order_ref: string }>;

describe("naming: the object comes from the verified company and user, never from input", () => {
  it("the same user id in two companies gets two different objects, with separate drafts", async () => {
    const userId = "same-user-id";
    const inA = userStateFor(env.USER_STATE, { orgId: "company-a", userId });
    const inB = userStateFor(env.USER_STATE, { orgId: "company-b", userId });
    expect(tenantObjectName({ orgId: "company-a", userId })).toBe("org:company-a:user:same-user-id");
    expect(inA.id.equals(inB.id)).toBe(false);

    await inA.changeDraft({ customer: "Only in A", lines: [{ product: "A tea", quantity: 3 }] });
    expect((await inA.getDraft())?.customer).toBe("Only in A");
    expect(await inB.getDraft()).toBeNull();
    // Rate limits are separate too.
    expect((await inA.checkRate()).ok).toBe(true);
    expect(await inB.checkRate()).toEqual({ ok: true, remaining: RATE_LIMIT.calls - 1 });
  });

  it("no draft tool takes a user, company or object name as input", async () => {
    const { client } = await seededUser("Saima");
    const { tools } = await client.listTools();
    for (const name of ["add_to_draft", "view_draft", "clear_draft", "submit_draft"]) {
      const props = Object.keys((tools.find((t) => t.name === name)!.inputSchema.properties ?? {}) as object);
      expect(props.filter((p) => /user|org|company|tenant|object|draft_id/i.test(p)), name).toEqual([]);
    }
  });
});

describe("a draft order built over several tool calls", () => {
  let me: Awaited<ReturnType<typeof seededUser>>;
  beforeAll(async () => {
    me = await seededUser("Tahira");
  });

  it("adds, changes and removes lines across calls, then submits once and clears the draft", async () => {
    expect((await me.client.callTool({ name: "view_draft", arguments: {} })).structuredContent).toEqual({ draft: null });

    // Message 1: the customer (any case: the catalog's name is kept).
    const one = await me.client.callTool({ name: "add_to_draft", arguments: { customer: "city mart" } });
    expect(one.isError, text(one)).toBeFalsy();
    expect(text(one)).toContain("Still needed before submit_draft: at least one product");
    // Message 2: two products.
    await me.client.callTool({ name: "add_to_draft", arguments: { items: [{ product: "Sugar 1kg", quantity: 5 }, { product: "black tea 950g", quantity: 2 }] } });
    // Message 3: change one quantity, remove the other, add a third.
    const three = await me.client.callTool({
      name: "add_to_draft",
      arguments: { items: [{ product: "Sugar 1kg", quantity: 8 }, { product: "Black tea 950g", quantity: 0 }, { product: "Basmati rice 5kg", quantity: 1 }] },
    });
    const draft = (three.structuredContent as DraftOut).draft!;
    expect(draft.customer).toBe("City Mart");
    expect(draft.lines.map((l) => [l.product, l.quantity])).toEqual([["Sugar 1kg", 8], ["Basmati rice 5kg", 1]]);
    expect(draft.estimated_total).toBeGreaterThan(0);
    expect(Date.parse(draft.expires_at) - Date.now()).toBeGreaterThan(DRAFT_TTL_MS - 60_000);

    const viewed = await me.client.callTool({ name: "view_draft", arguments: {} });
    expect((viewed.structuredContent as DraftOut).draft!.draft_id).toBe(draft.draft_id);

    const submitted = await me.client.callTool({ name: "submit_draft", arguments: {} });
    expect(submitted.isError, text(submitted)).toBeFalsy();
    const order = submitted.structuredContent as { order_ref: string; customer: string; lines: Array<{ product: string; quantity: number }>; already_saved: boolean };
    expect(order.already_saved).toBe(false);
    expect(order.customer).toBe("City Mart");
    expect(order.lines.map((l) => [l.product, l.quantity])).toEqual([["Sugar 1kg", 8], ["Basmati rice 5kg", 1]]);
    // In Neon, tagged with the draft it came from; the draft is gone.
    expect(await ordersFromDraft(me.orgId, draft.draft_id)).toEqual([{ order_ref: order.order_ref }]);
    expect(await me.stub.getDraft()).toBeNull();
  });

  it("checks names against the catalog when they are added, and changes nothing on a mistake", async () => {
    await me.client.callTool({ name: "add_to_draft", arguments: { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }] } });
    const before = await me.stub.getDraft();
    const bad = await me.client.callTool({ name: "add_to_draft", arguments: { items: [{ product: "Sugar 1kg", quantity: 9 }, { product: "Unicorn milk", quantity: 1 }] } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("No product called 'Unicorn milk'");
    const noCustomer = await me.client.callTool({ name: "add_to_draft", arguments: { customer: "Nobody Ltd" } });
    expect(noCustomer.isError).toBe(true);
    expect((await me.stub.getDraft())?.lines).toEqual(before?.lines);
    await me.stub.clearDraft();
  });

  it("refuses to submit a draft that isn't complete, saying what is missing", async () => {
    const none = await me.client.callTool({ name: "submit_draft", arguments: {} });
    expect(none.isError).toBe(true);
    expect(text(none)).toContain("no draft order");
    await me.client.callTool({ name: "add_to_draft", arguments: { items: [{ product: "Sugar 1kg", quantity: 1 }] } });
    const noCustomer = await me.client.callTool({ name: "submit_draft", arguments: {} });
    expect(noCustomer.isError).toBe(true);
    expect(text(noCustomer)).toContain("no customer yet");
    await me.stub.clearDraft();
  });

  it("a retry after the draft couldn't be cleared returns the SAME order, never a second one", async () => {
    await me.client.callTool({ name: "add_to_draft", arguments: { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 4 }] } });
    const draft = (await me.stub.getDraft())!;
    const first = await me.client.callTool({ name: "submit_draft", arguments: {} });
    const ref = (first.structuredContent as { order_ref: string }).order_ref;

    // Simulate the failure: the order was saved, but the draft is still there.
    await runInDurableObject(me.stub, (_instance, state) => {
      state.storage.sql.exec("INSERT INTO draft (id, draft_id, customer, updated_at) VALUES (1, ?, 'City Mart', ?)", draft.draftId, Date.now());
      state.storage.sql.exec("INSERT INTO draft_lines (key, product, quantity, position) VALUES ('sugar 1kg', 'Sugar 1kg', 4, 1)");
    });

    const retry = await me.client.callTool({ name: "submit_draft", arguments: {} });
    expect(retry.isError, text(retry)).toBeFalsy();
    expect(retry.structuredContent).toMatchObject({ order_ref: ref, already_saved: true });
    expect(text(retry)).toContain("no second order was recorded");
    expect(await ordersFromDraft(me.orgId, draft.draftId)).toHaveLength(1);
    expect(await me.stub.getDraft()).toBeNull();
  });

  it("clear_draft asks for confirmation first (two-call fallback), then discards", async () => {
    await me.client.callTool({ name: "add_to_draft", arguments: { customer: "City Mart" } });
    const ask = await me.client.callTool({ name: "clear_draft", arguments: {} });
    expect(ask.structuredContent).toMatchObject({ done: false, needsConfirmation: true, confirmation_token: expect.any(String) });
    expect(await me.stub.getDraft()).not.toBeNull();
    const confirmation_token = (ask.structuredContent as { confirmation_token: string }).confirmation_token;
    const done = await me.client.callTool({ name: "clear_draft", arguments: { confirmation_token } });
    expect(done.structuredContent).toEqual({ done: true, cleared: true });
    expect(await me.stub.getDraft()).toBeNull();
  });

  it("a draft can't pass 20 products; the change that would is refused whole", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "lines-test", userId: "u1" });
    const twenty = Array.from({ length: 20 }, (_, i) => ({ product: `P${i}`, quantity: 1 }));
    expect((await stub.changeDraft({ lines: twenty })).ok).toBe(true);
    const more = await stub.changeDraft({ customer: "X", lines: [{ product: "P20", quantity: 1 }] });
    expect(more.ok).toBe(false);
    const draft = (await stub.getDraft())!;
    expect(draft.lines).toHaveLength(20);
    expect(draft.customer).toBeNull(); // the customer in the refused change wasn't kept either
  });
});

describe("per-user rate limit on write tools", () => {
  it("25 truly simultaneous calls: exactly 20 pass, and the rest say when to retry", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "rate-test", userId: crypto.randomUUID() });
    const results = await Promise.all(Array.from({ length: 25 }, () => stub.checkRate()));
    expect(results.filter((r) => r.ok)).toHaveLength(RATE_LIMIT.calls);
    const refused = results.filter((r) => !r.ok) as Array<{ ok: false; retryAfterSeconds: number }>;
    expect(refused).toHaveLength(5);
    for (const r of refused) expect(r.retryAfterSeconds).toBeGreaterThan(0), expect(r.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("the window slides: a minute after the first call, one more is allowed", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "rate-test", userId: crypto.randomUUID() });
    const t0 = 1_000_000;
    for (let i = 0; i < RATE_LIMIT.calls; i++) expect((await stub.checkRate(t0 + i * 1000)).ok).toBe(true);
    expect(await stub.checkRate(t0 + 30_000)).toEqual({ ok: false, retryAfterSeconds: 30 });
    expect((await stub.checkRate(t0 + 60_001)).ok).toBe(true);
  });

  it("through MCP: the 21st write call in a minute is refused with a recoverable error; reads still work", async () => {
    const { client, stub } = await seededUser("Uzma");
    // clear_draft with no draft is a cheap write call: it still counts.
    const calls = await Promise.all(Array.from({ length: RATE_LIMIT.calls }, () => client.callTool({ name: "clear_draft", arguments: {} })));
    expect(calls.every((r) => !r.isError)).toBe(true);
    const limited = await client.callTool({ name: "add_to_draft", arguments: { customer: "City Mart" } });
    expect(limited.isError).toBe(true);
    expect(text(limited)).toMatch(/Rate limit reached: each user can make at most 20 changes per minute\. Nothing was changed\. Try again in \d+ seconds/);
    expect(text(limited)).toContain("don't retry straight away");
    expect(await stub.getDraft()).toBeNull(); // the refused call changed nothing
    const read = await client.callTool({ name: "view_draft", arguments: {} });
    expect(read.isError).toBeFalsy();
  });

  // About 26 tool calls in a row, each opening a fresh Neon connection in tests (no Hyperdrive pool):
  // ~31 s from Pakistan, more from GitHub's eastus2 runner to Neon in Singapore (7 Dec: timed out at 30 s in CI).
  it("every write tool is limited and no read tool is (the limit is applied by readOnlyHint)", { timeout: 120_000 }, async () => {
    const { client } = await seededUser("Wajiha");
    await Promise.all(Array.from({ length: RATE_LIMIT.calls }, () => client.callTool({ name: "clear_draft", arguments: {} })));
    const { tools } = await client.listTools();
    const writers = tools.filter((t) => t.annotations?.readOnlyHint !== true);
    expect(writers.map((t) => t.name).sort()).toEqual(
      ["add_policy_document", "add_to_draft", "approve_report", "bulk_import_orders", "clear_draft", "confirm_sales_report", "create_order", "generate_sales_report", "invite_member", "remove_member", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings", "upgrade_plan"],
    );
    // Valid arguments for each, so the refusal comes from the limit, not the schema.
    const args: Record<string, Record<string, unknown>> = {
      add_policy_document: { document_id: "rate-notes", text: "# Rate notes\n1. A note only for my company." },
      add_to_draft: { customer: "City Mart" },
      approve_report: { report_id: crypto.randomUUID() },
      start_sales_report: { year: 2026 },
      generate_sales_report: { from: "2026-01", to: "2026-03" },
      confirm_sales_report: { report_id: crypto.randomUUID(), confirm: true },
      bulk_import_orders: { csv: "ordered_at,customer,product,quantity\n2026-11-01,City Mart,Sugar 1kg,1" },
      clear_draft: {},
      create_order: { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }] },
      invite_member: { email: "someone@example.test" },
      remove_member: { email: "someone@example.test" },
      submit_draft: {},
      update_company_playbook: { sales_targets: ["A target line"], product_terms: [], sign_off_steps: [] },
      update_company_settings: { sales_threshold: 5 },
      upgrade_plan: { plan: "pro" },
    };
    for (const t of writers) {
      const r = await client.callTool({ name: t.name, arguments: args[t.name]! });
      expect(text(r), t.name).toContain("Rate limit reached");
    }
    const read = await client.callTool({ name: "get_company_settings", arguments: {} });
    expect(read.isError).toBeFalsy();
  });
});

describe("the alarm clears a stale draft", () => {
  it("a draft untouched for 24 hours is cleared; a recent one is kept and the alarm re-armed", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "alarm-test", userId: crypto.randomUUID() });
    await stub.changeDraft({ customer: "City Mart", lines: [{ product: "Sugar 1kg", quantity: 1 }] });
    const alarmAt = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(alarmAt! - Date.now()).toBeGreaterThan(DRAFT_TTL_MS - 60_000);

    // Fresh: the alarm fires early (e.g. after a change moved it) and keeps the draft.
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now()));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).not.toBeNull();
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBeGreaterThan(Date.now());

    // Stale: last touched 25 hours ago.
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.sql.exec("UPDATE draft SET updated_at = ?", Date.now() - 25 * 60 * 60 * 1000);
      await state.storage.setAlarm(Date.now());
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
  });
});
