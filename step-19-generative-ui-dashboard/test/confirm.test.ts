/**
 * Server-side confirmation for every destructive tool: remove_member,
 * add_policy_document when it replaces a document, clear_draft, and (since
 * step 16) update_company_playbook when it replaces the playbook.
 *
 * Step 16 seals it (src/confirm.ts):
 *  - a form (elicitation) where the user TYPES what the tool names, with a
 *    sealed requestState;
 *  - or a two-call fallback whose second call must send back a sealed
 *    confirmation_token.
 * Both are bound to the company, the user, the tool, the arguments and a
 * 5-minute expiry.
 *
 * Each refusal has its own test:
 *  - a forged answer with no state;
 *  - a tampered state;
 *  - an expired state;
 *  - one for other arguments;
 *  - one for another tool;
 *  - one from another user in the same company.
 * The cross-company replay is in test/tenancy/cross-tenant.test.ts.
 *
 * The cast:
 *  - Sana: admin of her company
 *  - Rafi: another admin of the same company
 *  - people Sana invites as members, one per removal test
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import type { ServerContext } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REFUSED, bindValue, confirmationCodec } from "../src/confirm";
import { callConfirmed, companiesOf, connect, getAccessToken, rawToolCall, signUp, type ElicitAnswer, type TestUser } from "./helpers";
import { dropCompany, owner } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

/*
 * Each describe block gets its own company and admin (Sana), because one admin
 * making every call here would pass step 11's 20-writes-a-minute limit. That's
 * the limit working, but not what these tests are about.
 */
let sana: TestUser;
let sanaOrg: string;
let sanaToken: string;
let asSana: Client;
let rafiToken: string;
let asRafi: Client;
const orgs: string[] = [];

/** Adds a person to Sana's company straight in D1 (no tool call, so no rate limit); returns their email. */
async function addPerson(name: string, role: "member" | "admin" = "member"): Promise<{ email: string; user: TestUser }> {
  const user = await signUp(name);
  await env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), sanaOrg, user.userId, role, Date.now()).run();
  return { email: user.email, user };
}
const newMember = (name: string) => addPerson(name);
const isMember = async (email: string) =>
  ((await env.DB.prepare(`SELECT count(*) AS n FROM member m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ? AND u.email = ?`).bind(sanaOrg, email).first<{ n: number }>())?.n ?? 0) > 0;

/** A fresh company for one describe block: Sana (admin) and Rafi, a second admin of it. */
function freshCompany() {
  beforeAll(async () => {
    sana = await signUp("Sana");
    sanaOrg = (await companiesOf(sana))[0]!.id;
    orgs.push(sanaOrg);
    sanaToken = await getAccessToken(sana);
    asSana = await connect(sanaToken);
    const rafi = await addPerson("Rafi", "admin");
    rafiToken = await getAccessToken(rafi.user, { orgId: sanaOrg });
    asRafi = await connect(rafiToken);
  }, 120_000);
}
afterAll(async () => {
  for (const org of orgs) await dropCompany(org);
});

/** Sana, connected with a client that can show forms and answers each one with `answer`. */
const withForm = (answer: () => ElicitAnswer) => connect(sanaToken, answer);
const typing = (confirm_text: string): ElicitAnswer => ({ action: "accept", content: { confirm_text } });
const tokenOf = (r: ToolResult) => (r.structuredContent as { confirmation_token: string }).confirmation_token;

describe("every destructive tool says so, and takes only a sealed confirmation_token for the fallback", () => {
  freshCompany();
  it("is marked destructive, its description says the server asks, and `confirm: true` is gone", async () => {
    const { tools } = await asSana.listTools();
    for (const name of ["remove_member", "add_policy_document", "clear_draft", "update_company_playbook"]) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.annotations?.destructiveHint, name).toBe(true);
      expect(t.description, name).toMatch(/confirmation/);
      const inputs = Object.keys(t.inputSchema.properties ?? {});
      expect(inputs, name).toContain("confirmation_token");
      expect(inputs, name).not.toContain("confirm");
    }
  });

  it("an old-style `confirm: true` is rejected by the schema, and nothing happens", async () => {
    const { email } = await newMember("Imran");
    const r = await asSana.callTool({ name: "remove_member", arguments: { email, confirm: true } });
    expect(r.isError).toBe(true);
    expect(await isMember(email)).toBe(true);
  });
});

describe("remove_member: the two-call fallback", () => {
  freshCompany();
  it("the first call removes nobody and returns a sealed token; the second, with it, removes", async () => {
    const { email } = await newMember("Tariq");
    const first = await asSana.callTool({ name: "remove_member", arguments: { email } });
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toMatchObject({ done: false, needsConfirmation: true, confirmation_token: expect.stringMatching(/^v1\./) });
    expect(text(first)).toContain("Tariq");
    expect(await isMember(email)).toBe(true);

    const second = await asSana.callTool({ name: "remove_member", arguments: { email, confirmation_token: tokenOf(first) } });
    expect(second.structuredContent).toMatchObject({ done: true, removed: { name: "Tariq", email } });
    expect(await isMember(email)).toBe(false);
  });

  it("a token for one person can't remove another (arguments are sealed)", async () => {
    const a = await newMember("Asad");
    const b = await newMember("Bushra");
    const forA = tokenOf(await asSana.callTool({ name: "remove_member", arguments: { email: a.email } }));
    const r = await asSana.callTool({ name: "remove_member", arguments: { email: b.email, confirmation_token: forA } });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(REFUSED);
    expect(await isMember(a.email)).toBe(true);
    expect(await isMember(b.email)).toBe(true);
  });

  it("another admin of the same company can't use Sana's token (the user is sealed)", async () => {
    const { email } = await newMember("Chand");
    const sanas = tokenOf(await asSana.callTool({ name: "remove_member", arguments: { email } }));
    const r = await asRafi.callTool({ name: "remove_member", arguments: { email, confirmation_token: sanas } });
    expect(text(r)).toBe(REFUSED);
    expect(await isMember(email)).toBe(true);
  });

  it("a token for another tool doesn't work here (the tool is sealed)", async () => {
    const { email } = await newMember("Danish");
    // A genuine token, same company, same person, same arguments: only the tool differs.
    const forOtherTool = await confirmationCodec(env.CONFIRM_STATE_KEY, { orgId: sanaOrg, userId: sana.userId }, "clear_draft", { email }).mint({ purpose: "confirm", mode: "token" }, {} as ServerContext);
    const r = await asSana.callTool({ name: "remove_member", arguments: { email, confirmation_token: forOtherTool } });
    expect(text(r)).toBe(REFUSED);
    expect(await isMember(email)).toBe(true);
  });

  it("a changed (tampered) token is refused", async () => {
    const { email } = await newMember("Erum");
    const token = tokenOf(await asSana.callTool({ name: "remove_member", arguments: { email } }));
    const [v, body, mac] = token.split(".");
    // Flip one character of the signed body: the HMAC no longer matches.
    const tampered = [v, body!.slice(0, -2) + (body!.endsWith("A") ? "B" : "A") + body!.slice(-1), mac].join(".");
    const r = await asSana.callTool({ name: "remove_member", arguments: { email, confirmation_token: tampered } });
    expect(text(r)).toBe(REFUSED);
    // A made-up token, with no key behind it, too.
    const made = await asSana.callTool({ name: "remove_member", arguments: { email, confirmation_token: "v1.eyJwIjp7fX0.AAAAAAAAAAAAAAAA" } });
    expect(text(made)).toBe(REFUSED);
    expect(await isMember(email)).toBe(true);
  });

  it("an expired token is refused", async () => {
    const { email } = await newMember("Faraz");
    // The same key and binding as the server, but a 1-second life.
    const codec = confirmationCodec(env.CONFIRM_STATE_KEY, { orgId: sanaOrg, userId: sana.userId }, "remove_member", { email }, 1);
    const shortLived = await codec.mint({ purpose: "confirm", mode: "token" }, {} as ServerContext);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const r = await asSana.callTool({ name: "remove_member", arguments: { email, confirmation_token: shortLived } });
    expect(text(r)).toBe(REFUSED);
    expect(await isMember(email)).toBe(true);
    // The control: the same token, minted with a normal life, works.
    const fresh = await confirmationCodec(env.CONFIRM_STATE_KEY, { orgId: sanaOrg, userId: sana.userId }, "remove_member", { email }).mint({ purpose: "confirm", mode: "token" }, {} as ServerContext);
    expect((await asSana.callTool({ name: "remove_member", arguments: { email, confirmation_token: fresh } })).structuredContent).toMatchObject({ done: true });
  });
});

describe("remove_member: the form (elicitation)", () => {
  freshCompany();
  it("the user sees a question naming the person and what to type; typing the email removes them", async () => {
    const { email } = await newMember("Uzma");
    const asked: string[] = [];
    const client = await connect(sanaToken, () => (asked.push("form"), typing(email.toUpperCase())));
    const r = await client.callTool({ name: "remove_member", arguments: { email } });
    expect(asked).toEqual(["form"]);
    expect(r.structuredContent).toMatchObject({ done: true, removed: { name: "Uzma" } });
    expect(await isMember(email)).toBe(false);
  });

  it("the form asks for exactly one text field, and says what to type", async () => {
    const { email } = await newMember("Gul");
    const first = await rawToolCall(sanaToken, "remove_member", { email });
    const form = first.result!.inputRequests!.confirm!;
    expect(form.method).toBe("elicitation/create");
    expect(Object.keys(form.params.requestedSchema.properties)).toEqual(["confirm_text"]);
    expect(form.params.message).toContain(`To confirm, type: ${email}`);
    expect(first.result!.requestState).toMatch(/^v1\./);
    expect(await isMember(email)).toBe(true);
  });

  it("typing something else removes nobody", async () => {
    const { email } = await newMember("Waqar");
    const client = await withForm(() => typing("yes"));
    const r = await client.callTool({ name: "remove_member", arguments: { email } });
    expect(r.structuredContent).toEqual({ done: false, cancelled: true });
    expect(await isMember(email)).toBe(true);
  });

  it("declining removes nobody", async () => {
    const { email } = await newMember("Vaneeza");
    const client = await withForm(() => ({ action: "decline" }));
    const r = await client.callTool({ name: "remove_member", arguments: { email } });
    expect(r.structuredContent).toEqual({ done: false, cancelled: true });
    expect(text(r)).toContain("Not removed");
    expect(await isMember(email)).toBe(true);
  });

  it("FORGED: an 'accept' sent on the first call, with no sealed state, is refused (the step 15 gap)", async () => {
    const { email } = await newMember("Hamid");
    const r = await rawToolCall(sanaToken, "remove_member", { email }, { inputResponses: { confirm: typing(email) } });
    expect(r.result?.isError).toBe(true);
    expect(r.result?.content?.[0]?.text).toBe(REFUSED);
    expect(await isMember(email)).toBe(true);
  });

  it("REPLAYED: the state from a form about one person can't confirm removing another", async () => {
    const a = await newMember("Iqra");
    const b = await newMember("Javed");
    const asked = await rawToolCall(sanaToken, "remove_member", { email: a.email });
    const r = await rawToolCall(sanaToken, "remove_member", { email: b.email }, { inputResponses: { confirm: typing(b.email) }, requestState: asked.result!.requestState! });
    expect(r.result?.content?.[0]?.text).toBe(REFUSED);
    expect(await isMember(a.email)).toBe(true);
    expect(await isMember(b.email)).toBe(true);
  });

  it("REPLAYED: another admin can't answer Sana's form with Sana's state", async () => {
    const { email } = await newMember("Kamal");
    const asked = await rawToolCall(sanaToken, "remove_member", { email });
    const r = await rawToolCall(rafiToken, "remove_member", { email }, { inputResponses: { confirm: typing(email) }, requestState: asked.result!.requestState! });
    expect(r.result?.content?.[0]?.text).toBe(REFUSED);
    expect(await isMember(email)).toBe(true);
  });

  it("a fallback token can't be used as a form's state (the mode is sealed too)", async () => {
    const { email } = await newMember("Lubna");
    const token = tokenOf(await asSana.callTool({ name: "remove_member", arguments: { email } }));
    const r = await rawToolCall(sanaToken, "remove_member", { email }, { inputResponses: { confirm: typing(email) }, requestState: token });
    expect(r.result?.content?.[0]?.text).toBe(REFUSED);
    expect(await isMember(email)).toBe(true);
  });

  it("an impossible removal is refused BEFORE any confirmation is asked (no form for a person who isn't here)", async () => {
    let asked = 0;
    const client = await withForm(() => (asked++, typing("x")));
    const self = await client.callTool({ name: "remove_member", arguments: { email: sana.email } });
    const nobody = await client.callTool({ name: "remove_member", arguments: { email: "nobody-here@example.test" } });
    expect(self.isError && nobody.isError).toBe(true);
    expect(asked).toBe(0);
  });
});

describe("what the seal binds", () => {
  freshCompany();
  it("bindValue is exactly: a version tag, company, user, tool and the arguments in canonical JSON", () => {
    const v = bindValue({ orgId: "org1", userId: "u1" }, "remove_member", { email: "a@b.c" });
    expect(v.split("\u0000")).toEqual(["stockroom.confirm.v1", "org1", "u1", "remove_member", '{"email":"a@b.c"}']);
    // Key order in the arguments doesn't change the binding; a value does.
    expect(bindValue({ orgId: "o", userId: "u" }, "t", { a: 1, b: 2 })).toBe(bindValue({ orgId: "o", userId: "u" }, "t", { b: 2, a: 1 }));
    expect(bindValue({ orgId: "o", userId: "u" }, "t", { a: 1 })).not.toBe(bindValue({ orgId: "o", userId: "u" }, "t", { a: 2 }));
  });

  it("the token is signed, not secret, and holds no company, user or email in the clear", async () => {
    const { email } = await newMember("Maha");
    const token = tokenOf(await asSana.callTool({ name: "remove_member", arguments: { email } }));
    const body = atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"));
    for (const secret of [sanaOrg, sana.userId, email]) expect(body).not.toContain(secret);
  });
});

describe("add_policy_document", () => {
  freshCompany();
  const V1 = "# Returns\n1. Unopened goods within 14 days.\n2. Opened goods are not returned.";
  const V2 = "# Returns\n1. Unopened goods within 7 days.";
  const rules = async () =>
    (await owner().query(`SELECT content FROM public.policy_passages WHERE org_id = $1 AND document_id = 'returns' ORDER BY line`, [sanaOrg])).map((r) => r.content);

  it("a NEW document needs no confirmation (nothing is lost)", async () => {
    let asked = 0;
    const client = await withForm(() => (asked++, typing("returns")));
    const r = await client.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V1 } });
    expect(r.structuredContent).toMatchObject({ done: true, version: 1 });
    expect(asked).toBe(0);
  });

  it("fallback: replacing it changes nothing until called again with the token; a token for other text is refused", async () => {
    const first = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V2 } });
    expect(first.structuredContent).toMatchObject({ done: false, needsConfirmation: true });
    expect(text(first)).toContain('"Returns" (returns, version 1)');
    expect(await rules()).toHaveLength(2);

    // The model swaps in different text with the same token: refused.
    const swapped = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: "# Returns\n1. Everything may be returned forever.", confirmation_token: tokenOf(first) } });
    expect(text(swapped)).toBe(REFUSED);
    expect(await rules()).toHaveLength(2);

    const second = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V2, confirmation_token: tokenOf(first) } });
    expect(second.structuredContent).toMatchObject({ done: true, version: 2, replaced_passages: 2 });
    expect(await rules()).toEqual(["Unopened goods within 7 days."]);
  });

  it("the same token can't replace it again once the version changed (the version it replaces is sealed)", async () => {
    const first = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V1 } });
    const done = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V1, confirmation_token: tokenOf(first) } });
    expect(done.structuredContent).toMatchObject({ done: true, version: 3 });
    const again = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V1, confirmation_token: tokenOf(first) } });
    expect(text(again)).toBe(REFUSED);
  });

  it("form: typing the document id replaces it; declining keeps the old rules", async () => {
    const no = await withForm(() => ({ action: "decline" }));
    const r = await no.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V2 } });
    expect(r.structuredContent).toEqual({ done: false, cancelled: true });
    expect(await rules()).toHaveLength(2);
    const yes = await withForm(() => typing("returns"));
    expect((await yes.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V2 } })).structuredContent).toMatchObject({ done: true });
    expect(await rules()).toEqual(["Unopened goods within 7 days."]);
  });
});

describe("update_company_playbook (destructive since step 16: a save replaces every line)", () => {
  freshCompany();
  const P1 = { sales_targets: ["Monthly revenue of at least PKR 500,000"], product_terms: [], sign_off_steps: [] };
  const P2 = { sales_targets: ["Monthly revenue of at least PKR 900,000"], product_terms: [], sign_off_steps: [] };
  const targets = async () => (await owner().query(`SELECT sales_targets FROM public.company_playbook WHERE org_id = $1`, [sanaOrg]))[0]?.sales_targets;

  it("the first playbook needs no confirmation; replacing it needs the token", async () => {
    const first = await asSana.callTool({ name: "update_company_playbook", arguments: P1 });
    expect(first.structuredContent).toMatchObject({ done: true });
    const ask = await asSana.callTool({ name: "update_company_playbook", arguments: P2 });
    expect(ask.structuredContent).toMatchObject({ done: false, needsConfirmation: true });
    expect(await targets()).toEqual(P1.sales_targets);
    const { second } = await callConfirmed(asSana, "update_company_playbook", P2);
    expect(second.structuredContent).toMatchObject({ done: true, playbook: { sales_targets: P2.sales_targets } });
    expect(await targets()).toEqual(P2.sales_targets);
  });

  it("form: typing REPLACE saves; anything else doesn't", async () => {
    const wrong = await withForm(() => typing("ok"));
    expect((await wrong.callTool({ name: "update_company_playbook", arguments: P1 })).structuredContent).toEqual({ done: false, cancelled: true });
    expect(await targets()).toEqual(P2.sales_targets);
    const right = await withForm(() => typing("replace"));
    expect((await right.callTool({ name: "update_company_playbook", arguments: P1 })).structuredContent).toMatchObject({ done: true });
    expect(await targets()).toEqual(P1.sales_targets);
  });
});
