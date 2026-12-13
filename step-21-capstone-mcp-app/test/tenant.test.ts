/**
 * Step 7, prompt 3: one tenant context per request.
 *
 *  - unit tests for the helpers every later step uses (tenantKey,
 *    tenantObjectName, the TenantEnvelope and its re-check) and for sealed
 *    page cursors;
 *  - the tenant directory in D1 (tier, binding, status), and what happens to a
 *    company that isn't set up or is closed;
 *  - negative tests through the real sign-in: a refresh after removal, a tool
 *    argument naming another company, a cursor from another person, and the
 *    one log line per tool call.
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { checkEnvelope, checkMembership, tenantEnvelope, tenantKey, tenantObjectName, type TenantContext } from "../src/tenant";
import { cursorSealer } from "../src/cursor";
import { RESOURCE, companiesOf, connect, getAccessToken, getTokens, refreshTokens, signUp, workerFetch, type TestUser } from "./helpers";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

const ctx = (over: Partial<TenantContext> = {}): TenantContext => ({
  orgId: "orgA",
  userId: "user1",
  role: "member",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "req-1",
  ...over,
});

describe("tenantKey: every KV key starts with the company", () => {
  it("builds org:<orgId>:<parts>", () => {
    expect(tenantKey(ctx(), "settings")).toBe("org:orgA:settings");
    expect(tenantKey(ctx(), "cache", "report", "2026-11")).toBe("org:orgA:cache:report:2026-11");
  });

  it("gives two companies different keys for the same name", () => {
    expect(tenantKey(ctx({ orgId: "orgA" }), "settings")).not.toBe(tenantKey(ctx({ orgId: "orgB" }), "settings"));
  });

  it.each([
    ["no parts", []],
    ["an empty part", [""]],
    ["a part with ':' (it could pose as another key)", ["x:org:orgB"]],
    ["a very long part", ["x".repeat(129)]],
  ])("refuses %s", (_label, parts) => {
    expect(() => tenantKey(ctx(), ...(parts as string[]))).toThrow();
  });

  it("refuses a company id that could break out of its prefix", () => {
    expect(() => tenantKey(ctx({ orgId: "orgA:settings" }), "x")).toThrow();
  });
});

describe("tenantObjectName: Durable Object names carry company and user", () => {
  it("is per user inside the company by default, or company-wide", () => {
    expect(tenantObjectName(ctx())).toBe("org:orgA:user:user1");
    expect(tenantObjectName(ctx(), "company")).toBe("org:orgA");
  });

  it("never lets the same user id in two companies share an object", () => {
    expect(tenantObjectName(ctx({ orgId: "orgA" }))).not.toBe(tenantObjectName(ctx({ orgId: "orgB" })));
  });

  it("refuses ids with ':'", () => {
    expect(() => tenantObjectName(ctx({ userId: "user1:x" }))).toThrow();
  });
});

describe("tenantEnvelope: what background work carries", () => {
  it("holds exactly the company, the user and the request, and nothing else", () => {
    expect(tenantEnvelope(ctx({ role: "admin" }))).toEqual({ orgId: "orgA", userId: "user1", requestId: "req-1" });
  });
});

describe("sealed page cursors", () => {
  const position = { k: "stock", id: "1217" };

  it("opens for the same company and user", async () => {
    const s = await cursorSealer("secret-1");
    expect(await s.open(ctx(), await s.seal(ctx(), position))).toEqual(position);
  });

  it.each([
    ["another company", ctx({ orgId: "orgB" })],
    ["another person in the same company", ctx({ userId: "user2" })],
  ])("is refused for %s", async (_label, other) => {
    const s = await cursorSealer("secret-1");
    expect(await s.open(other, await s.seal(ctx(), position))).toBeNull();
  });

  it("is refused when edited, made with another secret, or not ours at all", async () => {
    const s = await cursorSealer("secret-1");
    const cursor = await s.seal(ctx(), position);
    const [payload, mac] = cursor.split(".");
    const edited = btoa(JSON.stringify({ v: 2, k: "stock", id: "999" })).replaceAll("=", "");
    expect(await s.open(ctx(), `${edited}.${mac}`)).toBeNull();
    expect(await (await cursorSealer("secret-2")).open(ctx(), cursor)).toBeNull();
    for (const junk of ["not-a-cursor", payload!, `${cursor}.x`, "", "..."]) expect(await s.open(ctx(), junk)).toBeNull();
  });

  it("names no company or user in the cursor itself", async () => {
    const cursor = await (await cursorSealer("secret-1")).seal(ctx({ orgId: "org-visible?", userId: "user-visible?" }), position);
    const payload = atob(cursor.split(".")[0]!.replaceAll("-", "+").replaceAll("_", "/"));
    expect(payload).not.toContain("visible");
  });
});

describe("the tenant directory in D1", () => {
  let user: TestUser;
  let orgId: string;

  beforeAll(async () => {
    user = await signUp("Tariq");
    orgId = (await companiesOf(user))[0]!.id;
  });

  it("gives every new company a shared row, automatically", async () => {
    const row = await env.DB.prepare(`SELECT "tier", "databaseBinding", "status" FROM "tenant" WHERE "orgId" = ?`).bind(orgId).first();
    expect(row).toEqual({ tier: "shared", databaseBinding: "HYPERDRIVE", status: "active" });
  });

  it("puts the tier and binding in the context, with the role from the membership", async () => {
    const result = await checkMembership(env.DB, user.userId, orgId, "req-9");
    expect(result).toEqual({ ok: true, tenant: { orgId, userId: user.userId, role: "admin", tier: "shared", databaseBinding: "HYPERDRIVE", requestId: "req-9" } });
  });

  it("refuses a dedicated tier on the shared binding, or any binding that isn't a Hyperdrive one", async () => {
    await expect(env.DB.prepare(`UPDATE "tenant" SET "tier" = 'dedicated' WHERE "orgId" = ?`).bind(orgId).run()).rejects.toThrow();
    await expect(env.DB.prepare(`UPDATE "tenant" SET "databaseBinding" = 'DB' WHERE "orgId" = ?`).bind(orgId).run()).rejects.toThrow();
  });

  it("checkEnvelope re-reads today's role, not the one the work started with", async () => {
    const envelope = tenantEnvelope(ctx({ orgId, userId: user.userId, role: "admin" }));
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ? AND "organizationId" = ?`).bind(user.userId, orgId).run();
    const now = await checkEnvelope(env.DB, envelope);
    expect(now.ok && now.tenant.role).toBe("member");
    await env.DB.prepare(`UPDATE "member" SET "role" = 'owner' WHERE "userId" = ? AND "organizationId" = ?`).bind(user.userId, orgId).run();
  });
});

describe("a company that isn't set up, or is closed, is refused on the next call", () => {
  const listTools = (token: string) =>
    workerFetch(RESOURCE, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  it("closed: 403 with a clear message, and no new token from a refresh", async () => {
    const user = await signUp("Uzma");
    const orgId = (await companiesOf(user))[0]!.id;
    const tokens = await getTokens(user);
    expect((await listTools(tokens.access_token)).status).toBe(200);

    await env.DB.prepare(`UPDATE "tenant" SET "status" = 'closed', "reason" = 'test' WHERE "orgId" = ?`).bind(orgId).run();
    const res = await listTools(tokens.access_token);
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain("closed");
    expect(tokens.refresh_token).toBeTruthy();
    expect((await refreshTokens(tokens.refresh_token!)).ok).toBe(false);
  });

  it("not set up (no tenant row): 403, never a default database", async () => {
    const user = await signUp("Wajid");
    const orgId = (await companiesOf(user))[0]!.id;
    const token = await getAccessToken(user);
    await env.DB.prepare(`DELETE FROM "tenant" WHERE "orgId" = ?`).bind(orgId).run();
    const res = await listTools(token);
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain("isn't set up");
  });
});

describe("negative tests through the real sign-in", () => {
  it("a removed member gets no new token from a refresh", async () => {
    const user = await signUp("Yasir");
    const tokens = await getTokens(user);
    const ok = await refreshTokens(tokens.refresh_token!);
    expect(ok.status).toBe(200); // refreshing works while they are a member
    const fresh = (await ok.json()) as { refresh_token?: string };

    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(user.userId).run();
    expect((await refreshTokens(fresh.refresh_token ?? tokens.refresh_token!)).ok).toBe(false);
  });

  it("every tool refuses an argument that names a company or user, and nothing runs", async () => {
    const user = await signUp("Zara");
    const client = await connect(await getAccessToken(user));
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      for (const extra of [{ org_id: "someone-else" }, { orgId: "someone-else" }, { user_id: "someone-else" }, { company: "someone-else" }]) {
        const r = await client.callTool({ name: tool.name, arguments: extra });
        expect(r.isError, `${tool.name} accepted ${JSON.stringify(extra)}`).toBe(true);
      }
    }
  });

  it("a cursor from another person in the same company is refused", async () => {
    const owner = await signUp("Adeel");
    const orgId = (await companiesOf(owner))[0]!.id;
    // Two people in one company, each with their own cursor key (company + user).
    const ctxOwner = ctx({ orgId, userId: owner.userId });
    const ctxColleague = ctx({ orgId, userId: "colleague" });
    const s = await cursorSealer(env.BETTER_AUTH_SECRET);
    const cursor = await s.seal(ctxOwner, { k: "stock", id: "1" });
    expect(await s.open(ctxColleague, cursor)).toBeNull();

    // And through the tool: a cursor sealed for someone else is refused.
    const client = await connect(await getAccessToken(owner));
    const r = await client.callTool({ name: "get_stock_levels", arguments: { cursor: await s.seal(ctxColleague, { k: "stock", id: "1" }) } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("cursor isn't valid");

    // A cursor made for another LIST is refused too: stock cursors don't open purchase-order pages.
    const wrongList = await client.callTool({ name: "list_purchase_orders", arguments: { cursor: await s.seal(ctxOwner, { k: "stock", id: "1" }) } });
    expect(wrongList.isError).toBe(true);
  });
});

describe("one log line per tool call", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the request, company, user, tool, outcome and duration, and never the inputs", async () => {
    const user = await signUp("Bushra");
    const orgId = (await companiesOf(user))[0]!.id;
    const client = await connect(await getAccessToken(user));
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));

    await client.callTool({ name: "find_products", arguments: { query: "secret-product-name" } });
    const calls = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === "tool_call");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ orgId, userId: user.userId, tool: "find_products", outcome: "ok" });
    expect(typeof calls[0]!.requestId).toBe("string");
    expect(typeof calls[0]!.ms).toBe("number");
    expect(lines.join("\n")).not.toContain("secret-product-name");
  });
});
