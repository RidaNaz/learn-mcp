/**
 * Step 9: the server-side confirmation is back for every destructive tool
 * (remove_member, and add_policy_document when it replaces a document).
 * The step 2 pattern: a form (elicitation) when the client can show one,
 * otherwise a two-call fallback. Either way, nothing changes until the user
 * has said yes.
 *
 * The cast:
 *  - Sana: admin of her company
 *  - people Sana invites as members, one per removal test
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companiesOf, connect, getAccessToken, signUp, type ElicitAnswer, type TestUser } from "./helpers";
import { dropCompany, owner } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

let sana: TestUser;
let sanaOrg: string;
let sanaToken: string;
let asSana: Client;

/** Sana invites a new person, who accepts; returns their email. */
async function newMember(name: string): Promise<string> {
  const email = `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const invite = await asSana.callTool({ name: "invite_member", arguments: { email } });
  const invitationId = (invite.structuredContent as { link: string }).link.split("/invite/")[1]!;
  const person = await signUp(name, email);
  await person.browser.post("/api/auth/organization/accept-invitation", { invitationId });
  return email;
}
const isMember = async (email: string) =>
  ((await asSana.callTool({ name: "list_company_members", arguments: {} })).structuredContent as { members: Array<{ email: string }> }).members.some((m) => m.email === email);

/** Sana, connected with a client that can show forms and answers each one with `answer`. */
const withForm = (answer: () => ElicitAnswer) => connect(sanaToken, answer);

beforeAll(async () => {
  sana = await signUp("Sana");
  sanaOrg = (await companiesOf(sana))[0]!.id;
  sanaToken = await getAccessToken(sana);
  asSana = await connect(sanaToken);
}, 120_000);
afterAll(() => dropCompany(sanaOrg));

describe("both destructive tools say so, and take confirm only for the fallback", () => {
  it("are marked destructive, and their descriptions say the server asks for confirmation", async () => {
    const { tools } = await asSana.listTools();
    for (const name of ["remove_member", "add_policy_document"]) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.annotations?.destructiveHint, name).toBe(true);
      expect(t.description, name).toMatch(/confirmation/);
      expect(Object.keys(t.inputSchema.properties ?? {}), name).toContain("confirm");
    }
  });
});

describe("remove_member", () => {
  it("fallback: the first call removes nobody and asks; the second, with confirm: true, removes", async () => {
    const email = await newMember("Tariq");
    const first = await asSana.callTool({ name: "remove_member", arguments: { email } });
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toEqual({ done: false, needsConfirmation: true });
    expect(text(first)).toContain("Tariq");
    expect(text(first)).toContain("confirm: true");
    expect(await isMember(email)).toBe(true);

    const second = await asSana.callTool({ name: "remove_member", arguments: { email, confirm: true } });
    expect(second.structuredContent).toMatchObject({ done: true, removed: { name: "Tariq", email } });
    expect(await isMember(email)).toBe(false);
  });

  it("form: the user sees a question naming the person, and accepting removes them", async () => {
    const email = await newMember("Uzma");
    const asked: string[] = [];
    const client = await withForm(() => (asked.push("form"), { action: "accept", content: { confirm: true } }));
    const r = await client.callTool({ name: "remove_member", arguments: { email } });
    expect(asked).toEqual(["form"]);
    expect(r.structuredContent).toMatchObject({ done: true, removed: { name: "Uzma" } });
    expect(await isMember(email)).toBe(false);
  });

  it("form: declining removes nobody, even when the model passed confirm: true", async () => {
    const email = await newMember("Vaneeza");
    const client = await withForm(() => ({ action: "decline" }));
    const r = await client.callTool({ name: "remove_member", arguments: { email, confirm: true } });
    expect(r.structuredContent).toEqual({ done: false, cancelled: true });
    expect(text(r)).toContain("Not removed");
    expect(await isMember(email)).toBe(true);
  });

  it("form: accepting with the box unticked removes nobody", async () => {
    const email = await newMember("Waqar");
    const client = await withForm(() => ({ action: "accept", content: { confirm: false } }));
    const r = await client.callTool({ name: "remove_member", arguments: { email } });
    expect(r.structuredContent).toEqual({ done: false, cancelled: true });
    expect(await isMember(email)).toBe(true);
  });

  it("an impossible removal is refused BEFORE any confirmation is asked (no form for a person who isn't here)", async () => {
    let asked = 0;
    const client = await withForm(() => (asked++, { action: "accept", content: { confirm: true } }));
    const self = await client.callTool({ name: "remove_member", arguments: { email: sana.email } });
    const nobody = await client.callTool({ name: "remove_member", arguments: { email: "nobody-here@example.test" } });
    expect(self.isError && nobody.isError).toBe(true);
    expect(asked).toBe(0);
  });
});

describe("add_policy_document", () => {
  const V1 = "# Returns\n1. Unopened goods within 14 days.\n2. Opened goods are not returned.";
  const V2 = "# Returns\n1. Unopened goods within 7 days.";
  const rules = async () =>
    (await owner().query(`SELECT content FROM public.policy_passages WHERE org_id = $1 AND document_id = 'returns' ORDER BY line`, [sanaOrg])).map((r) => r.content);

  it("a NEW document needs no confirmation (nothing is lost)", async () => {
    let asked = 0;
    const client = await withForm(() => (asked++, { action: "accept", content: { confirm: true } }));
    const r = await client.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V1 } });
    expect(r.structuredContent).toMatchObject({ done: true, version: 1 });
    expect(asked).toBe(0);
  });

  it("fallback: replacing it changes nothing until called again with confirm: true", async () => {
    const first = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V2 } });
    expect(first.structuredContent).toEqual({ done: false, needsConfirmation: true });
    expect(text(first)).toContain('"Returns" (returns, version 1)');
    expect(await rules()).toHaveLength(2);

    const second = await asSana.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V2, confirm: true } });
    expect(second.structuredContent).toMatchObject({ done: true, version: 2, replaced_passages: 2 });
    expect(await rules()).toEqual(["Unopened goods within 7 days."]);
  });

  it("form: declining a replacement keeps the old rules", async () => {
    const client = await withForm(() => ({ action: "decline" }));
    const r = await client.callTool({ name: "add_policy_document", arguments: { document_id: "returns", text: V1, confirm: true } });
    expect(r.structuredContent).toEqual({ done: false, cancelled: true });
    expect(await rules()).toEqual(["Unopened goods within 7 days."]);
  });
});
