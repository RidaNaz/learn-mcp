/**
 * add_policy_document (step 8): admins add or replace a policy document.
 *
 * The cast:
 *  - Hina: admin of her company
 *  - Omar: invited into Hina's company as a member
 *  - Zara: admin of another company, which has a document with the same id
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POLICY_LIMITS } from "../src/policy";
import { callConfirmed, companiesOf, connect, getAccessToken, signUp } from "./helpers";
import { dropCompany, owner } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
interface Saved { document_id: string; title: string; version: number; passages: number; replaced_passages: number; model: string }

let asHina: Client, asOmar: Client, asZara: Client;
let hinaOrg: string, zaraOrg: string;

const V1 = "# Discounts\n1. New customers may get at most 10% off.\n2. Regular customers may get 5% off.\n3. Larger discounts need the owner's approval.";
const V2 = "# Discount rules\n1. New customers may get at most 7% off,\n   on their first order only.\n2. Regular customers may get 4% off.";

const add = (c: Client, args: Record<string, unknown>) => c.callTool({ name: "add_policy_document", arguments: args });
const passagesOf = (org: string, documentId = "discounts") =>
  owner().query(`SELECT line, content FROM public.policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line`, [org, documentId]);

beforeAll(async () => {
  const hina = await signUp("Hina");
  hinaOrg = (await companiesOf(hina))[0]!.id;
  asHina = await connect(await getAccessToken(hina));

  const zara = await signUp("Zara");
  zaraOrg = (await companiesOf(zara))[0]!.id;
  asZara = await connect(await getAccessToken(zara));

  // Omar joins Hina's company as a member, through the invitation tool.
  const omarEmail = `omar-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const invite = await asHina.callTool({ name: "invite_member", arguments: { email: omarEmail } });
  const invitationId = (invite.structuredContent as { link: string }).link.split("/invite/")[1]!;
  const omar = await signUp("Omar", omarEmail);
  await omar.browser.post("/api/auth/organization/accept-invitation", { invitationId });
  asOmar = await connect(await getAccessToken(omar, { orgId: hinaOrg }));
}, 120_000);
afterAll(async () => {
  await dropCompany(hinaOrg);
  await dropCompany(zaraOrg);
});

describe("add_policy_document", () => {
  it("an admin adds a document: one passage per numbered rule, embedded, version 1", async () => {
    const r = await add(asHina, { document_id: "discounts", text: V1 });
    expect(r.isError, text(r)).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ done: true, document_id: "discounts", title: "Discounts", version: 1, passages: 3, replaced_passages: 0, model: "test-hash-v1" });
    expect(await passagesOf(hinaOrg)).toHaveLength(3);
    // ...and search finds it straight away, cited by the new document's title and rule.
    const s = await asHina.callTool({ name: "search_sales_policy", arguments: { question: "How much off can a new customer get?" } });
    expect((s.structuredContent as { passages: Array<{ citation: string }> }).passages[0]!.citation).toBe("Discounts, rule 1");
  });

  it("replacing it swaps every old rule for the new ones, with no old line left behind", async () => {
    const { second: r } = await callConfirmed(asHina, "add_policy_document", { document_id: "discounts", text: V2 });
    expect(r.isError, text(r)).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ title: "Discount rules", version: 2, passages: 2, replaced_passages: 3 });
    expect(await passagesOf(hinaOrg)).toEqual([
      { line: 1, content: "New customers may get at most 7% off, on their first order only." },
      { line: 2, content: "Regular customers may get 4% off." },
    ]);
    expect(text(r)).toMatch(/Replaced .* version 2/);
  });

  it("a title given in the call wins over the heading", async () => {
    const r = await add(asHina, { document_id: "returns", title: "Returns policy", text: "# Returns\n1. Unopened goods within 14 days." });
    expect((r.structuredContent as Saved).title).toBe("Returns policy");
  });

  it("the same document id in another company is a different document: replacing mine leaves theirs alone", async () => {
    const z = await add(asZara, { document_id: "discounts", text: "# Discounts\n1. Zara-only: no discounts at all." });
    expect(z.isError, text(z)).toBeFalsy();
    await callConfirmed(asHina, "add_policy_document", { document_id: "discounts", text: V2 });
    expect(await passagesOf(zaraOrg)).toEqual([{ line: 1, content: "Zara-only: no discounts at all." }]);
    const [doc] = await owner().query(`SELECT version FROM public.policy_documents WHERE org_id = $1 AND document_id = 'discounts'`, [zaraOrg]);
    expect(doc!.version).toBe(1);
  });

  it("a member is refused, and nothing changes", async () => {
    const before = await passagesOf(hinaOrg);
    const r = await add(asOmar, { document_id: "discounts", text: V1 });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/admin/i);
    expect(await passagesOf(hinaOrg)).toEqual(before);
  });

  it.each([
    ["a document over the size limit", { document_id: "big", text: `# Big\n1. ${"x".repeat(POLICY_LIMITS.maxChars)}` }, /8000|too_big|at most/i],
    ["a document with too many rules", { document_id: "many", text: `# Many\n${Array.from({ length: 51 }, (_, i) => `${i + 1}. rule ${i + 1}`).join("\n")}` }, /51 rules/],
    ["a document with no numbered rules", { document_id: "plain", text: "# Plain\nJust prose, no rules." }, /No numbered rules/],
    ["a repeated rule number", { document_id: "twice", text: "# Twice\n1. a\n1. b" }, /appears twice/],
    ["a bad document id", { document_id: "Bad Id!", text: V1 }, /lower-case/],
    ["a company id slipped in", { document_id: "discounts", text: V1, org_id: "someone-else" }, /./],
  ])("refuses %s with a clear error, and stores nothing", async (_label, args, message) => {
    const before = await owner().query(`SELECT count(*)::int AS n FROM public.policy_passages WHERE org_id = $1`, [hinaOrg]);
    const r = await add(asHina, args);
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(message);
    expect(await owner().query(`SELECT count(*)::int AS n FROM public.policy_passages WHERE org_id = $1`, [hinaOrg])).toEqual(before);
  });
});
