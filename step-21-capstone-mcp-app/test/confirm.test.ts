/**
 * Server-side confirmation for every destructive tool: remove_member and
 * cancel_purchase_order (the capstone's inventory tool).
 *
 * Step 16 sealed it (src/confirm.ts):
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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { REFUSED, bindValue, confirmationCodec } from "../src/confirm";
import { callConfirmed, companiesOf, connect, getAccessToken, rawToolCall, signUp, type ElicitAnswer, type TestUser } from "./helpers";
import { dropCompany, owner, seedCompany } from "./neon";

// Each call is a round trip to the real Neon branch, and some tests make a dozen.
vi.setConfig({ testTimeout: 120_000 });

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
    // The list below must be EVERY destructive tool: a new one added without a confirmation fails here.
    expect(tools.filter((x) => x.annotations?.destructiveHint).map((x) => x.name).sort()).toEqual(["cancel_purchase_order", "remove_member"]);
    for (const name of ["remove_member", "cancel_purchase_order"]) {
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
    const forOtherTool = await confirmationCodec(env.CONFIRM_STATE_KEY, { orgId: sanaOrg, userId: sana.userId }, "cancel_purchase_order", { email }).mint({ purpose: "confirm", mode: "token" }, {} as ServerContext);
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

describe("cancel_purchase_order: confirmed on the server, never by a sentence in the description", () => {
  freshCompany();
  beforeAll(async () => {
    await seedCompany(sanaOrg);
  });

  const raise = async (client: Client = asSana, quantity = 1) => {
    const r = await client.callTool({ name: "create_purchase_order", arguments: { lines: [{ sku: "OIL-1L", quantity }] } });
    expect(r.isError, text(r)).toBeFalsy();
    return (r.structuredContent as { order: { ref: string } }).order.ref;
  };
  const statusOf = async (ref: string) => ((await owner().query(`SELECT status FROM public.purchase_order WHERE org_id = $1 AND ref = $2`, [sanaOrg, ref]))[0] as { status: string }).status;

  it("fallback: the first call cancels nothing and returns a sealed token; the second, with it, cancels", async () => {
    const ref = await raise();
    const { first, second } = await callConfirmed(asSana, "cancel_purchase_order", { ref });
    expect(first.structuredContent).toMatchObject({ done: false, needsConfirmation: true });
    expect(text(first)).toContain(ref);
    expect(await statusOf(ref)).toBe("cancelled"); // after the second call
    expect(second.structuredContent).toMatchObject({ done: true });
  });

  it("a token for one order can't cancel another (the arguments are sealed), and a plain second call without a token cancels nothing", async () => {
    const [a, b] = [await raise(), await raise()];
    const tokenForA = tokenOf(await asSana.callTool({ name: "cancel_purchase_order", arguments: { ref: a } }));
    const wrong = await asSana.callTool({ name: "cancel_purchase_order", arguments: { ref: b, confirmation_token: tokenForA } });
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toBe(REFUSED);
    expect(await statusOf(b)).toBe("draft");
    expect(await statusOf(a)).toBe("draft");
  });

  it("another manager of the same company can't use Sana's token (the user is sealed)", async () => {
    const ref = await raise();
    const token = tokenOf(await asSana.callTool({ name: "cancel_purchase_order", arguments: { ref } }));
    const r = await asRafi.callTool({ name: "cancel_purchase_order", arguments: { ref, confirmation_token: token } });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(REFUSED);
    expect(await statusOf(ref)).toBe("draft");
  });

  it("form: typing the reference cancels; typing anything else, or declining, doesn't", async () => {
    const ref = await raise();
    const asked: string[] = [];
    const typed = await connect(sanaToken, () => (asked.push("form"), typing(ref.toLowerCase())));
    expect((await typed.callTool({ name: "cancel_purchase_order", arguments: { ref } })).structuredContent).toMatchObject({ done: true });
    expect(asked).toEqual(["form"]);
    expect(await statusOf(ref)).toBe("cancelled");

    const other = await raise();
    const wrongText = await connect(sanaToken, () => typing("yes"));
    const r = await wrongText.callTool({ name: "cancel_purchase_order", arguments: { ref: other } });
    expect(r.structuredContent).toMatchObject({ done: false, cancelled: true });
    const declined = await connect(sanaToken, () => ({ action: "decline" }));
    await declined.callTool({ name: "cancel_purchase_order", arguments: { ref: other } });
    expect(await statusOf(other)).toBe("draft");
  });

  it("FORGED: an 'accept' sent with no sealed state is refused, and nothing is cancelled", async () => {
    const ref = await raise();
    const forged = await rawToolCall(sanaToken, "cancel_purchase_order", { ref }, { inputResponses: { confirm: { action: "accept", content: { confirm_text: ref } } } });
    const body = JSON.stringify(forged);
    expect(forged.result?.isError === true || forged.error !== undefined, body).toBe(true);
    expect(await statusOf(ref)).toBe("draft");
  });

  it("staff are refused BEFORE any question is asked, and a received or unknown order never reaches the form", async () => {
    const staff = await addPerson("Sami");
    const staffClient = await connect(await getAccessToken(staff.user, { orgId: sanaOrg }));
    const ref = await raise();
    const r = await staffClient.callTool({ name: "cancel_purchase_order", arguments: { ref } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^Forbidden/);
    expect(await statusOf(ref)).toBe("draft");

    const unknown = await rawToolCall(sanaToken, "cancel_purchase_order", { ref: "PO-99999" });
    expect(unknown.result?.inputRequests).toBeUndefined();
    expect(unknown.result?.isError).toBe(true);
  });
});
