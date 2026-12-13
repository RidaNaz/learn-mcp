/**
 * Phase F: the draft the owner comes back to, the export, and the follow-up
 * that re-checks the starter before it writes.
 */
import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { afterAll, describe, expect, it, vi } from "vitest";
import { FOLLOW_EVENT, followUpAuthority, followUpId } from "../src/order-follow-up";
import { dropCompany } from "./neon";
import { data, newCompany, text, type TestCompany } from "./inventory-helpers";

vi.setConfig({ testTimeout: 120_000 });

describe("the order draft", () => {
  let co: TestCompany;
  afterAll(() => dropCompany(co.orgId));

  it("a manager can leave a list and save it later; staff cannot", async () => {
    co = await newCompany("Draft");
    const staff = await co.addStaff("Clerk");
    const manager = co.manager.client;
    expect((await staff.client.callTool({ name: "update_order_draft", arguments: { lines: [{ sku: "OIL-1L", quantity: 2 }] } })).isError).toBe(true);

    const updated = await manager.callTool({ name: "update_order_draft", arguments: { lines: [{ sku: "OIL-1L", quantity: 4 }], notes: "finish tonight" } });
    expect(updated.isError, text(updated)).toBeFalsy();
    const again = data<{ draft: { lines: Array<{ sku: string; quantity: number }> } }>(await manager.callTool({ name: "get_order_draft", arguments: {} }));
    expect(again.draft.lines).toEqual([{ sku: "OIL-1L", quantity: 4 }]);

    const saved = await manager.callTool({ name: "save_draft_as_order", arguments: {} });
    expect(saved.isError, text(saved)).toBeFalsy();
    expect(data<{ order: { status: string } }>(saved).order.status).toBe("draft");
    expect(data<{ draft: null }>(await manager.callTool({ name: "get_order_draft", arguments: {} })).draft).toBeNull();
  });
});

describe("export", () => {
  let co: TestCompany;
  afterAll(() => dropCompany(co.orgId));

  it("returns this company's stock as text", async () => {
    co = await newCompany("Export");
    const r = await co.manager.client.callTool({ name: "export_inventory", arguments: {} });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).toContain("RICE-5K");
    expect(data<{ stock_rows: number }>(r).stock_rows).toBeGreaterThan(0);
  });
});

describe("the follow-up re-checks before it writes", () => {
  const orgs: string[] = [];
  afterAll(() => Promise.all(orgs.map((id) => dropCompany(id))));

  it("a demotion after the run has started stops it, and nothing is recorded as done", async () => {
    const co = await newCompany("Follow");
    orgs.push(co.orgId);
    const made = await co.manager.client.callTool({ name: "create_purchase_order", arguments: { lines: [{ sku: "RICE-5K", quantity: 100 }] } });
    const ref = data<{ order: { ref: string } }>(made).order.ref;
    await co.manager.client.callTool({ name: "submit_purchase_order", arguments: { ref } });

    const id = followUpId(co.orgId, ref, "approval");
    await using run = await introspectWorkflowInstance(env.ORDER_FOLLOW_UP, id);
    await run.waitForStepResult({ name: "check the starter" });
    await env.DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`).bind(co.manager.user.userId, co.orgId).run();
    await run.modify(async (m) => {
      await m.mockEvent({ type: FOLLOW_EVENT, payload: { requestId: "after-demotion" } });
    });
    await run.waitForStatus("complete");
    const output = await run.getOutput();
    expect(output).toMatchObject({ kind: "stopped" });
    expect(JSON.stringify(output)).toContain("no longer a manager");
  });

  it("removal is refused by the same check the step calls", async () => {
    const co = await newCompany("Removed");
    orgs.push(co.orgId);
    const envelope = { orgId: co.orgId, userId: co.manager.user.userId, requestId: "t" };
    expect((await followUpAuthority(env.DB, envelope)).ok).toBe(true);
    await env.DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`).bind(envelope.userId, envelope.orgId).run();
    const stopped = await followUpAuthority(env.DB, envelope);
    expect(stopped.ok).toBe(false);
    if (!stopped.ok) expect(stopped.reason).toContain("no longer a member");
  });
});
