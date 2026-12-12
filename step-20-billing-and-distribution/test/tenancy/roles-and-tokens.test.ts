/**
 * Tenant isolation and roles, through the real sign-in and token check.
 *
 * The cast (as in NOTES.md):
 *  - User A: admin of Acme
 *  - User B: admin of Bolt (another company)
 *  - User C: invited into Acme as a member (and has a personal company too)
 *
 * Acme and Bolt both get the demo sales on the Neon dev branch, then each gets
 * one marker customer only it has, so a leak in either direction would show.
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RESOURCE, companiesOf, connect, getAccessToken, signUp, workerFetch, type FlowLog, type TestUser } from "../helpers";
import { YEAR, dropCompany, owner, seedCompany } from "../neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
const data = <T>(r: ToolResult) => r.structuredContent as T;

let userA: TestUser, userB: TestUser, userC: TestUser;
let acmeId: string, boltId: string;
let clientA: Client, clientB: Client, clientC: Client;
let tokenC: string;

beforeAll(async () => {
  // A and B sign up; each gets a personal company, which we rename for clarity.
  userA = await signUp("Amna");
  userB = await signUp("Bilal");
  acmeId = (await companiesOf(userA))[0]!.id;
  await userA.browser.post("/api/auth/organization/update", { organizationId: acmeId, data: { name: "Acme" } });
  boltId = (await companiesOf(userB))[0]!.id;
  await userB.browser.post("/api/auth/organization/update", { organizationId: boltId, data: { name: "Bolt" } });

  // A invites C into Acme; C signs up with the invited email and accepts.
  const cEmail = `chand-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const invite = await userA.browser.post<{ id: string }>("/api/auth/organization/invite-member", { email: cEmail, role: "member", organizationId: acmeId });
  userC = await signUp("Chand", cEmail);
  await userC.browser.post("/api/auth/organization/accept-invitation", { invitationId: invite.id });

  // Both companies get the demo sales, then each gets one customer only it has.
  await seedCompany(acmeId);
  await seedCompany(boltId);
  const sql = owner();
  await sql.query(`UPDATE public.customers SET name = 'Acme-only Traders' WHERE org_id = $1 AND email = 'orders@shaheen.example'`, [acmeId]);
  await sql.query(`UPDATE public.customers SET name = 'Bolt-only Traders' WHERE org_id = $1 AND email = 'orders@shaheen.example'`, [boltId]);

  clientA = await connect(await getAccessToken(userA));
  clientB = await connect(await getAccessToken(userB));
  tokenC = await getAccessToken(userC, { orgId: acmeId });
  clientC = await connect(tokenC);
});
afterAll(async () => {
  await dropCompany(acmeId);
  await dropCompany(boltId);
});

const customersSeenBy = async (client: Client) => {
  const r = await client.callTool({ name: "answer_business_question", arguments: { question: "best_customers", ...YEAR, limit: 50 } });
  return data<{ rows: Array<{ customer: string }> }>(r).rows.map((row) => row.customer);
};

describe("tenant isolation: each company sees only its own sales", () => {
  it("A sees Acme's customers and never Bolt's; B sees Bolt's and never Acme's", async () => {
    const seenByA = await customersSeenBy(clientA);
    expect(seenByA).toContain("Acme-only Traders");
    expect(seenByA).not.toContain("Bolt-only Traders");

    const seenByB = await customersSeenBy(clientB);
    expect(seenByB).toContain("Bolt-only Traders");
    expect(seenByB).not.toContain("Acme-only Traders");
  });

  it("the spreadsheet comparison and the schema counts are per company too", async () => {
    const r = await clientB.callTool({ name: "compare_designs", arguments: { comparison: "one_time_customers" } });
    const names = data<{ normalized: Array<{ customer: string }> }>(r).normalized.map((row) => row.customer);
    expect(names).not.toContain("Acme-only Traders");

    const stranger = await connect(await getAccessToken(await signUp("Nida")));
    const schema = await stranger.callTool({ name: "describe_schema", arguments: {} });
    const counts = data<{ tables: Array<{ rowsInYourCompany: number }> }>(schema).tables.map((t) => t.rowsInYourCompany);
    expect(counts).toEqual([0, 0, 0, 0, 0]); // a new company has no rows, and sees no one else's
    expect(await customersSeenBy(stranger)).toEqual([]);
  });

  it("a member of the SAME company (C) sees that company's sales: business data is per company", async () => {
    expect(await customersSeenBy(clientC)).toEqual(await customersSeenBy(clientA));
  });

  it("no tool, resource or prompt takes a company or user ID: the company comes only from the token", async () => {
    const { tools } = await clientA.listTools();
    const { prompts } = await clientA.listPrompts();
    const inputs = [
      ...tools.flatMap((t) => Object.keys((t.inputSchema.properties ?? {}) as object)),
      ...prompts.flatMap((p) => (p.arguments ?? []).map((a) => a.name)),
    ];
    for (const name of inputs) expect(name).not.toMatch(/org|company|tenant|user|sql/i);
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
