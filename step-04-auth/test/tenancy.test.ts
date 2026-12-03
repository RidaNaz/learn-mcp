/**
 * Tenant isolation and roles, through the real sign-in and token check.
 *
 * The cast (as in NOTES.md):
 *  - User A: admin of Acme
 *  - User B: admin of Bolt (another company)
 *  - User C: invited into Acme as a member (and has a personal company too)
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { beforeAll, describe, expect, it } from "vitest";
import { RESOURCE, companiesOf, connect, getAccessToken, signUp, workerFetch, type FlowLog, type TestUser } from "./helpers";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
const data = <T>(r: ToolResult) => r.structuredContent as T;

let userA: TestUser, userB: TestUser, userC: TestUser;
let acmeId: string;
let clientA: Client, clientB: Client, clientC: Client;
let tokenC: string;
let noteOfA: string;

beforeAll(async () => {
  // A and B sign up; each gets a personal company, which we rename for clarity.
  userA = await signUp("Amna");
  userB = await signUp("Bilal");
  acmeId = (await companiesOf(userA))[0]!.id;
  await userA.browser.post("/api/auth/organization/update", { organizationId: acmeId, data: { name: "Acme" } });
  const boltId = (await companiesOf(userB))[0]!.id;
  await userB.browser.post("/api/auth/organization/update", { organizationId: boltId, data: { name: "Bolt" } });

  // A invites C into Acme; C signs up with the invited email and accepts.
  const cEmail = `chand-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const invite = await userA.browser.post<{ id: string }>("/api/auth/organization/invite-member", { email: cEmail, role: "member", organizationId: acmeId });
  userC = await signUp("Chand", cEmail);
  await userC.browser.post("/api/auth/organization/accept-invitation", { invitationId: invite.id });

  clientA = await connect(await getAccessToken(userA));
  clientB = await connect(await getAccessToken(userB));
  tokenC = await getAccessToken(userC, { orgId: acmeId });
  clientC = await connect(tokenC);

  const created = await clientA.callTool({
    name: "create_note",
    arguments: { title: "Acme secret pricing", body: "Ali gets 12% off.", customer: "Karachi Foods", tags: ["pricing"] },
  });
  noteOfA = data<{ id: string }>(created).id;
});

describe("tenant isolation: no one sees another user's notes", () => {
  it("stores A's note under A's company and user prefix", async () => {
    const key = `org:${acmeId}:user:${userA.userId}:note:${noteOfA}`;
    expect(await env.NOTES.get(key)).not.toBeNull();
  });

  it("another company's admin (B) can't list, read, attach or delete A's note", async () => {
    const list = await clientB.callTool({ name: "list_notes", arguments: {} });
    expect(data<{ notes: unknown[] }>(list).notes).toHaveLength(0);

    const get = await clientB.callTool({ name: "get_note", arguments: { id: noteOfA } });
    expect(get.isError).toBe(true);
    // Same message as for a note that doesn't exist: no hint that it does.
    expect(text(get)).toContain(`No note has the ID '${noteOfA}'`);

    const { resources } = await clientB.listResources();
    expect(resources).toHaveLength(0);
    await expect(clientB.readResource({ uri: `note://${noteOfA}` })).rejects.toThrow();

    const del = await clientB.callTool({ name: "delete_note", arguments: { id: noteOfA, confirm: true } });
    expect(del.isError).toBe(true);
    expect((await clientA.callTool({ name: "get_note", arguments: { id: noteOfA } })).isError).toBeFalsy();
  });

  it("a member of the SAME company (C) still can't see A's notes: notes are per user", async () => {
    const list = await clientC.callTool({ name: "list_notes", arguments: {} });
    expect(data<{ notes: unknown[] }>(list).notes).toHaveLength(0);
    const get = await clientC.callTool({ name: "get_note", arguments: { id: noteOfA } });
    expect(get.isError).toBe(true);
  });
});

describe("roles: list_company_members is admin-only", () => {
  it("an admin sees only their own company's members, with roles", async () => {
    const r = await clientA.callTool({ name: "list_company_members", arguments: {} });
    expect(r.isError).toBeFalsy();
    const members = data<{ members: Array<{ email: string; role: string }> }>(r).members;
    expect(members.map((m) => [m.email, m.role]).sort()).toEqual([[userA.email, "admin"], [userC.email, "member"]].sort());
    expect(members.map((m) => m.email)).not.toContain(userB.email);
  });

  it("a member gets a clear 403-style error", async () => {
    const r = await clientC.callTool({ name: "list_company_members", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Forbidden: only company admins");
    expect(text(r)).toContain("'member'");
  });
});

describe("companies: chosen while connecting, sealed in the token", () => {
  it("someone in two companies is asked which one, and the token carries that one", async () => {
    expect(await companiesOf(userC)).toHaveLength(2);
    const log: FlowLog = { pages: [] };
    const token = await getAccessToken(userC, { orgId: acmeId, log });
    // Always asked which company. Consent was already given for Acme (in
    // beforeAll) and is remembered per company, so it isn't asked again.
    expect(log.pages).toEqual(["/select-company"]);
    const claims = JSON.parse(atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { org: string };
    expect(claims.org).toBe(acmeId);
  });

  it("an invitation only works for the invited email address", async () => {
    const invite = await userA.browser.post<{ id: string }>("/api/auth/organization/invite-member", {
      email: `someone-${crypto.randomUUID().slice(0, 8)}@example.test`,
      role: "member",
      organizationId: acmeId,
    });
    const stranger = await signUp("Stranger");
    await expect(stranger.browser.post("/api/auth/organization/accept-invitation", { invitationId: invite.id })).rejects.toThrow();
    expect(await companiesOf(stranger)).toHaveLength(1);
  });
});

describe("tokens: only real, untampered tokens get in", () => {
  const call = (token: string) =>
    workerFetch(RESOURCE, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  it("rejects a garbage token with 401", async () => {
    expect((await call("not-a-real-token")).status).toBe(401);
  });

  it("rejects a token whose company was changed (the signature breaks)", async () => {
    const [header, payload, signature] = tokenC.split(".");
    const claims = JSON.parse(atob(payload!.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;
    claims.org = "someone-elses-company";
    const forged = btoa(JSON.stringify(claims)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    expect((await call(`${header}.${forged}.${signature}`)).status).toBe(401);
  });
});

describe("membership and role are re-checked on every request", () => {
  it("a demoted admin loses the admin tool on the very next call", async () => {
    const outsider = await signUp("Dania");
    const client = await connect(await getAccessToken(outsider));
    expect((await client.callTool({ name: "list_company_members", arguments: {} })).isError).toBeFalsy();

    await env.DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ?`).bind(outsider.userId).run();
    const after = await client.callTool({ name: "list_company_members", arguments: {} });
    expect(after.isError).toBe(true);
    expect(text(after)).toContain("'member'");
  });

  it("a removed member gets 403 on the next request, with the same token", async () => {
    const removed = await signUp("Erum");
    const token = await getAccessToken(removed);
    expect((await (await connect(token)).listTools()).tools.length).toBeGreaterThan(0);

    await env.DB.prepare(`DELETE FROM member WHERE userId = ?`).bind(removed.userId).run();
    const res = await workerFetch(RESOURCE, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain("no longer a member");
  });
});
