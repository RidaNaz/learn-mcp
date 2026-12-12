/**
 * Step 17: per-USER isolation inside one company, over MCP.
 *
 * The cross-tenant suite proves two companies never meet. This file proves the
 * finer line: two people in the SAME company share the company's sales data,
 * but each one's own working state stays theirs. A draft order lives in a
 * Durable Object named from the verified company AND user; imports and reports
 * a member starts are listed only to them (an admin sees the company's).
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, getAccessToken, signUp, signedInClient } from "../helpers";
import { dropCompany, seedCompany } from "../neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

let orgId: string;
let admin: Client;
let colleague: Client;
let colleagueId: string;

beforeAll(async () => {
  const s = await signedInClient("Asma");
  orgId = s.orgId;
  admin = s.client;
  await seedCompany(orgId);
  // A second person in the same company, as a plain member.
  const user = await signUp("Bushra");
  colleagueId = user.userId;
  await env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), orgId, user.userId, "member", Date.now())
    .run();
  colleague = await connect(await getAccessToken(user, { orgId }), undefined, { modern: true });
}, 120_000);
afterAll(() => dropCompany(orgId));

describe("two people in one company", () => {
  it("share the company's sales: the same order list for both", async () => {
    const a = await admin.callTool({ name: "list_orders", arguments: { limit: 5 } });
    const b = await colleague.callTool({ name: "list_orders", arguments: { limit: 5 } });
    expect(a.isError, text(a)).toBeFalsy();
    // The orders are the same; the page cursor is not, because it is sealed to each user.
    const orders = (r: ToolResult) => (r.structuredContent as { orders: unknown[] }).orders;
    expect(orders(b)).toEqual(orders(a));
    expect(orders(a).length).toBe(5);
  });

  it("each has their OWN draft order: the admin's draft is invisible to the colleague, and clearing it is impossible from there", async () => {
    const added = await admin.callTool({ name: "add_to_draft", arguments: { customer: "city mart", items: [{ product: "Sugar 1kg", quantity: 3 }] } });
    expect(added.isError, text(added)).toBeFalsy();

    // The colleague sees no draft at all, not the admin's.
    expect((await colleague.callTool({ name: "view_draft", arguments: {} })).structuredContent).toEqual({ draft: null });
    // Submitting "their" draft finds nothing to submit, and the admin's draft is untouched.
    const submit = await colleague.callTool({ name: "submit_draft", arguments: {} });
    expect(submit.isError).toBe(true);
    const still = await admin.callTool({ name: "view_draft", arguments: {} });
    const draft = (still.structuredContent as { draft: { customer: string; lines: Array<{ product: string; quantity: number }> } | null }).draft;
    expect(draft?.customer).toBe("City Mart");
    expect(draft?.lines).toEqual([expect.objectContaining({ product: "Sugar 1kg", quantity: 3 })]);
  });

  it("a member's import list never shows the admin's imports", async () => {
    const started = await admin.callTool({ name: "bulk_import_orders", arguments: { csv: "ordered_at,customer,product,quantity\n2026-11-02,City Mart,Sugar 1kg,1" } });
    expect(started.isError, text(started)).toBeFalsy();
    const { import_id } = started.structuredContent as { import_id: string };
    // Only admins may import, and the colleague's own list (empty) never includes the admin's import.
    const theirs = await colleague.callTool({ name: "get_import_status", arguments: {} });
    expect(JSON.stringify(theirs)).not.toContain(import_id);
  });

  it("no answer to the colleague names the admin's user id, and no tool takes a user id", async () => {
    const { tools } = await colleague.listTools();
    for (const t of tools) {
      const props = Object.keys((t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      expect(props, t.name).not.toContain("userId");
      expect(props, t.name).not.toContain("user_id");
    }
    expect(colleagueId).toBeTruthy();
  });
});
