/**
 * Step 7, prompt 5: company settings, members and switching.
 *
 * The cast:
 *  - Kiran: admin of her company (shared tier)
 *  - Laila: invited into Kiran's company as a member (and has her own too)
 *  - Moiz:  admin of another company
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tenantKey } from "../src/tenant";
import { RESOURCE, companiesOf, connect, getAccessToken, getTokens, refreshTokens, signUp, workerFetch, type TestUser } from "./helpers";
import { owner } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
type Settings = { currency: string; fiscal_year_start_month: number; sales_threshold: number; updated_at: string };

let kiran: TestUser, laila: TestUser, moiz: TestUser;
let kiranOrg: string, moizOrg: string;
let asKiran: Client, asLaila: Client, asMoiz: Client;

/** Kiran invites `email` with the tool and returns the invitation id from the link. */
async function invite(email: string, role = "member"): Promise<string> {
  const r = await asKiran.callTool({ name: "invite_member", arguments: { email, role } });
  expect(r.isError, text(r)).toBeFalsy();
  const link = (r.structuredContent as { link: string }).link;
  expect(link).toMatch(/\/invite\/[\w-]+$/);
  return link.split("/invite/")[1]!;
}

beforeAll(async () => {
  kiran = await signUp("Kiran");
  kiranOrg = (await companiesOf(kiran))[0]!.id;
  asKiran = await connect(await getAccessToken(kiran));

  moiz = await signUp("Moiz");
  moizOrg = (await companiesOf(moiz))[0]!.id;
  asMoiz = await connect(await getAccessToken(moiz));

  // Laila joins Kiran's company through the tool's invitation, as a member.
  const lailaEmail = `laila-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const invitationId = await invite(lailaEmail);
  laila = await signUp("Laila", lailaEmail);
  await laila.browser.post("/api/auth/organization/accept-invitation", { invitationId });
  asLaila = await connect(await getAccessToken(laila, { orgId: kiranOrg }));
});
afterAll(async () => {
  for (const org of [kiranOrg, moizOrg]) await owner().query(`DELETE FROM public.company_settings WHERE org_id = $1`, [org]);
});

describe("company settings: stored per company in Neon, cached per company in KV", () => {
  it("before anything is set, says so instead of inventing defaults", async () => {
    const r = await asKiran.callTool({ name: "get_company_settings", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as { settings: Settings | null }).settings).toBeNull();
    expect(text(r)).toContain("hasn't set its settings yet");
  });

  it("the first save needs all three settings", async () => {
    const r = await asKiran.callTool({ name: "update_company_settings", arguments: { currency: "PKR" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Missing: fiscal_year_start_month, sales_threshold");
  });

  it("an admin saves them, everyone in the company reads them, and the read is cached under org:<orgId>:settings", async () => {
    const saved = await asKiran.callTool({ name: "update_company_settings", arguments: { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 } });
    expect(saved.isError, text(saved)).toBeFalsy();

    const r = await asLaila.callTool({ name: "get_company_settings", arguments: {} });
    expect((r.structuredContent as { settings: Settings }).settings).toMatchObject({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 });
    expect(text(r)).toContain("July");

    const cached = await env.SETTINGS_CACHE.get<{ settings: Settings }>(tenantKey({ orgId: kiranOrg }, "settings"), "json");
    expect(cached?.settings.currency).toBe("PKR");
  });

  it("an update changes only what was given, and clears the cache so the next read is fresh", async () => {
    const r = await asKiran.callTool({ name: "update_company_settings", arguments: { sales_threshold: 75000 } });
    expect(r.isError, text(r)).toBeFalsy();
    expect(await env.SETTINGS_CACHE.get(tenantKey({ orgId: kiranOrg }, "settings"))).toBeNull();
    const now = (await asLaila.callTool({ name: "get_company_settings", arguments: {} })).structuredContent as { settings: Settings };
    expect(now.settings).toMatchObject({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 75000 });
  });

  it("a member can't change them: a clear 403-style error, and nothing changes", async () => {
    const r = await asLaila.callTool({ name: "update_company_settings", arguments: { sales_threshold: 1 } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Forbidden: only company admins can change company settings");
    expect(text(r)).toContain("'member'");
    const [row] = await owner().query(`SELECT sales_threshold::float8 AS t FROM public.company_settings WHERE org_id = $1`, [kiranOrg]);
    expect(row!.t).toBe(75000);
  });

  it("another company never sees them, from Neon or from the cache", async () => {
    const r = await asMoiz.callTool({ name: "get_company_settings", arguments: {} });
    expect((r.structuredContent as { settings: Settings | null }).settings).toBeNull();
    // Even with a (planted) entry in KV under Kiran's company, Moiz's key is a different one.
    await env.SETTINGS_CACHE.put(tenantKey({ orgId: kiranOrg }, "settings"), JSON.stringify({ v: 1, settings: { currency: "EUR", fiscal_year_start_month: 1, sales_threshold: 1, updated_at: "x" } }));
    const again = await asMoiz.callTool({ name: "get_company_settings", arguments: {} });
    expect((again.structuredContent as { settings: Settings | null }).settings).toBeNull();
    await env.SETTINGS_CACHE.delete(tenantKey({ orgId: kiranOrg }, "settings"));
  });

  it("rejects values outside the rules before touching the database", async () => {
    for (const args of [{ currency: "BTC" }, { fiscal_year_start_month: 13 }, { sales_threshold: -1 }, {}]) {
      const r = await asKiran.callTool({ name: "update_company_settings", arguments: args });
      expect(r.isError, JSON.stringify(args)).toBe(true);
    }
  });
});

describe("list_my_companies: which companies, and which one this connection is in", () => {
  it("lists both of Laila's companies, marks the current one, and says how to switch: by reconnecting", async () => {
    const r = await asLaila.callTool({ name: "list_my_companies", arguments: {} });
    const companies = (r.structuredContent as { companies: Array<{ name: string; role: string; current: boolean }> }).companies;
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current)).toEqual([{ name: "Kiran's company", role: "member", current: true }]);
    expect(text(r)).toContain("reconnect");
    expect(JSON.stringify(r)).not.toContain(kiranOrg); // names only, never ids
  });
});

describe("invite_member", () => {
  it("is admin-only", async () => {
    const r = await asLaila.callTool({ name: "invite_member", arguments: { email: "someone@example.test" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Forbidden: only company admins can invite people");
  });

  it("refuses to invite someone who is already a member", async () => {
    const r = await asKiran.callTool({ name: "invite_member", arguments: { email: laila.email } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("already a member");
  });

  it("only the invited email can accept, and inviting again replaces the old link", async () => {
    const email = `nadia-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const first = await invite(email);
    const stranger = await signUp("Stranger");
    await expect(stranger.browser.post("/api/auth/organization/accept-invitation", { invitationId: first })).rejects.toThrow();

    const second = await invite(email);
    const nadia = await signUp("Nadia", email);
    await expect(nadia.browser.post("/api/auth/organization/accept-invitation", { invitationId: first })).rejects.toThrow();
    await nadia.browser.post("/api/auth/organization/accept-invitation", { invitationId: second });
    expect((await companiesOf(nadia)).map((c) => c.id)).toContain(kiranOrg);
  });

  it("an admin invitation makes an admin", async () => {
    const email = `omar-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const id = await invite(email, "admin");
    const omar = await signUp("Omar", email);
    await omar.browser.post("/api/auth/organization/accept-invitation", { invitationId: id });
    const asOmar = await connect(await getAccessToken(omar, { orgId: kiranOrg }));
    expect((await asOmar.callTool({ name: "list_company_members", arguments: {} })).isError).toBeFalsy();
  });
});

describe("remove_member", () => {
  const listTools = (token: string) =>
    workerFetch(RESOURCE, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  it("is admin-only", async () => {
    const r = await asLaila.callTool({ name: "remove_member", arguments: { email: kiran.email } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Forbidden: only company admins can remove people");
  });

  it("won't let an admin remove themselves", async () => {
    const r = await asKiran.callTool({ name: "remove_member", arguments: { email: kiran.email } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("can't remove yourself");
  });

  it("gives the same answer for an unknown email and for someone in another company", async () => {
    const unknown = await asKiran.callTool({ name: "remove_member", arguments: { email: "nobody-here@example.test" } });
    const elsewhere = await asKiran.callTool({ name: "remove_member", arguments: { email: moiz.email } });
    expect(text(unknown).replace("nobody-here@example.test", "X")).toBe(text(elsewhere).replace(moiz.email, "X"));
    expect(await companiesOf(moiz)).toHaveLength(1); // and Moiz is untouched
  });

  it("removes a member: their next call is refused, their refresh gets no token, and their own company is untouched", async () => {
    const email = `pari-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const id = await invite(email);
    const pari = await signUp("Pari", email);
    await pari.browser.post("/api/auth/organization/accept-invitation", { invitationId: id });
    const tokens = await getTokens(pari, { orgId: kiranOrg });
    expect((await listTools(tokens.access_token)).status).toBe(200);

    // The first call only asks for confirmation (step 9): Pari still has access.
    const ask = await asKiran.callTool({ name: "remove_member", arguments: { email } });
    expect(ask.isError, text(ask)).toBeFalsy();
    expect(ask.structuredContent).toMatchObject({ done: false, needsConfirmation: true });
    expect((await listTools(tokens.access_token)).status).toBe(200);

    // Step 16: the second call sends back the sealed token from the first.
    const confirmation_token = (ask.structuredContent as { confirmation_token: string }).confirmation_token;
    const r = await asKiran.callTool({ name: "remove_member", arguments: { email, confirmation_token } });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).toContain("Removed Pari");

    expect((await listTools(tokens.access_token)).status).toBe(403);
    expect((await refreshTokens(tokens.refresh_token!)).ok).toBe(false);
    // Pari's personal company still works for her.
    expect((await companiesOf(pari)).map((c) => c.id)).not.toContain(kiranOrg);
    expect((await listTools(await getAccessToken(pari))).status).toBe(200);
  });
});

describe("the dedicated tier keeps its settings in its own database", () => {
  it("saves a dedicated company's settings only in the enterprise database", async () => {
    const quddus = await signUp("Quddus");
    const org = (await companiesOf(quddus))[0]!.id;
    await env.DB.prepare(`UPDATE "tenant" SET "tier" = 'dedicated', "databaseBinding" = 'HYPERDRIVE_ENTERPRISE', "reason" = 'test' WHERE "orgId" = ?`).bind(org).run();
    const client = await connect(await getAccessToken(quddus));
    try {
      const r = await client.callTool({ name: "update_company_settings", arguments: { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 1000 } });
      expect(r.isError, text(r)).toBeFalsy();
      const count = async (db: "shared" | "enterprise") => (await owner(db).query(`SELECT count(*)::int AS n FROM public.company_settings WHERE org_id = $1`, [org]))[0]!.n;
      expect(await count("enterprise")).toBe(1);
      expect(await count("shared")).toBe(0);
    } finally {
      await owner("enterprise").query(`DELETE FROM public.company_settings WHERE org_id = $1`, [org]);
    }
  });
});
