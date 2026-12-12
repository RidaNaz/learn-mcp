/**
 * search_sales_policy and find_products (step 8): they cite or abstain.
 *
 * A company gets company A's sample policies and its product descriptions,
 * embedded with the test embedder (the same one the server uses in tests), in
 * the shared dev database. Its own-words questions must find the rule that
 * answers them, with document and rule number; an off-topic question must
 * abstain, never cite the closest wrong rule.
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testEmbedder, toPgVector } from "../src/embed";
import { splitPolicy } from "../src/policy";
import { codeTerms } from "../src/search";
import { signedInClient } from "./helpers";
import { dropCompany, owner, seedCompany } from "./neon";
import credit from "../policies/company-a/credit-terms.md?raw";
import discounts from "../policies/company-a/discounts.md?raw";
import returns from "../policies/company-a/returns.md?raw";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
interface Passage { document_id: string; line: number; citation: string; content: string; similarity: number }
interface PolicyResult { abstained: boolean; message: string; passages: Passage[]; best_similarity: number | null; threshold: number; model: string }
interface ProductResult { abstained: boolean; message: string; products: Array<{ name: string; similarity: number | null; matched_by: string[] }> }

let client: Client, orgId: string;
let empty: { client: Client; orgId: string };

/** Loads documents and product embeddings for a company, as `npm run embed --test` would. */
async function loadPolicies(org: string): Promise<void> {
  const sql = owner();
  for (const [id, body] of [["discounts", discounts], ["returns", returns], ["credit-terms", credit]] as const) {
    const doc = splitPolicy(id, body);
    const vectors = await testEmbedder.embed(doc.passages.map((p) => p.content));
    await sql.query(`INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, 'test')`, [org, id, doc.title]);
    for (const [i, p] of doc.passages.entries()) {
      await sql.query(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, $2, $3, $4, $5::vector, $6)`,
        [org, id, p.line, p.content, toPgVector(vectors[i]!), testEmbedder.model],
      );
    }
  }
  const products = await sql.query(`SELECT product_id::text AS id, description FROM public.products WHERE org_id = $1 AND description IS NOT NULL`, [org]);
  const vectors = await testEmbedder.embed(products.map((p) => p.description as string));
  for (const [i, p] of products.entries()) {
    await sql.query(`UPDATE public.products SET description_embedding = $3::vector, description_model = $4 WHERE org_id = $1 AND product_id = $2`, [org, p.id, toPgVector(vectors[i]!), testEmbedder.model]);
  }
}

beforeAll(async () => {
  ({ client, orgId } = await signedInClient("Sana"));
  await seedCompany(orgId);
  await loadPolicies(orgId);
  const e = await signedInClient("Erum");
  empty = { client: e.client, orgId: e.orgId };
  await seedCompany(empty.orgId); // sales data, but no policies loaded
}, 120_000);
afterAll(async () => {
  await dropCompany(orgId);
  await dropCompany(empty.orgId);
});

const ask = async (c: Client, question: string) => {
  const r = await c.callTool({ name: "search_sales_policy", arguments: { question } });
  return { r, s: r.structuredContent as PolicyResult };
};

describe("search_sales_policy cites the rule that answers the question", () => {
  it.each([
    ["Can I give a new shop 15% off?", "discounts", 1],
    ["How long do customers have to pay?", "credit-terms", 1],
    ["What is our rule for sending back opened items?", "returns", 1],
  ])("%s → %s, rule %i, in the top three", async (question, document, line) => {
    const { r, s } = await ask(client, question);
    expect(r.isError, text(r)).toBeFalsy();
    expect(s.abstained).toBe(false);
    expect(s.passages.length).toBeLessThanOrEqual(3);
    expect(s.passages.some((p) => p.document_id === document && p.line === line), JSON.stringify(s.passages)).toBe(true);
  });

  it("each passage carries its citation and similarity, closest first, all above the threshold", async () => {
    const { r, s } = await ask(client, "Can I give a new shop 15% off?");
    expect(s.passages[0]).toMatchObject({ document_id: "discounts", line: 1, citation: "Discounts, rule 1" });
    expect(s.passages[0]!.content).toContain("at most 10% off");
    const sims = s.passages.map((p) => p.similarity);
    expect([...sims].sort((a, b) => b - a)).toEqual(sims);
    expect(sims.every((x) => x >= s.threshold)).toBe(true);
    expect(s.model).toBe(testEmbedder.model);
    // The text tells the model to cite, and shows the citation.
    expect(text(r)).toContain("(Discounts, rule 1)");
    expect(text(r)).toMatch(/cite/i);
  });

  it.each(["What will the weather be in Lahore tomorrow?", "Who won the cricket match?"])("abstains for an off-topic question: %s", async (question) => {
    const { r, s } = await ask(client, question);
    expect(r.isError).toBeFalsy();
    expect(s).toMatchObject({ abstained: true, passages: [] });
    expect(s.best_similarity!).toBeLessThan(s.threshold);
    expect(text(r)).toMatch(/don't cover it/);
  });

  it("a company with no policies loaded abstains and says how to add them", async () => {
    const { s } = await ask(empty.client, "Can I give a new shop 15% off?");
    expect(s).toMatchObject({ abstained: true, passages: [], best_similarity: null });
    expect(s.message).toMatch(/no sales policies loaded/);
  });

  it("passages embedded by a different model are never compared: a clear error asks for a re-load", async () => {
    await owner().query(`UPDATE public.policy_passages SET embedding_model = 'another-model' WHERE org_id = $1`, [orgId]);
    try {
      const { r } = await ask(client, "Can I give a new shop 15% off?");
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/different model/);
    } finally {
      await owner().query(`UPDATE public.policy_passages SET embedding_model = $2 WHERE org_id = $1`, [orgId, testEmbedder.model]);
    }
  });

  it("refuses a question that is too short or too long", async () => {
    for (const question of ["hi", "x".repeat(501)]) {
      const r = await client.callTool({ name: "search_sales_policy", arguments: { question } });
      expect(r.isError, question.slice(0, 10)).toBe(true);
    }
  });
});

describe("codeTerms: the code-like words matched by full-text search", () => {
  it.each([
    ["Do we have anything in 750ml?", ["750ml"]],
    ["Is the 1.5L 6-pack in stock?", ["1.5l", "6"]],
    ["something to clean dishes", []],
    ["750ml' | !( & ) -- DROP TABLE", ["750ml"]],
  ])("%s → %j", (input, terms) => {
    expect(codeTerms(input)).toEqual(terms);
  });
});

describe("find_products searches the catalog by meaning", () => {
  const find = async (c: Client, description: string, limit?: number) =>
    (await c.callTool({ name: "find_products", arguments: { description, ...(limit ? { limit } : {}) } })).structuredContent as ProductResult;

  it.each([
    ["something for washing dishes", "Dishwashing liquid 750ml"],
    ["a healthy snack to give as a gift", "Mixed nuts 250g"],
  ])("%s → %s first", async (description, product) => {
    const s = await find(client, description);
    expect(s.abstained).toBe(false);
    expect(s.products[0]!.name).toBe(product);
  });

  it("abstains when nothing in the catalog is close", async () => {
    const s = await find(client, "a laptop charger");
    expect(s).toMatchObject({ abstained: true, products: [] });
    expect(s.message).toMatch(/don't sell anything that matches/);
  });

  // Hybrid search (prompt 7): sizes and codes aren't meaning, so they're matched by words in the name.
  it.each([
    ["Do we have anything in 750ml?", "Dishwashing liquid 750ml"],
    ["Is the 1.5L 6-pack in stock?", "Mineral water 1.5L (6-pack)"],
    ["What's the price of the 5L can?", "Cooking oil 5L"],
  ])("finds a product by a size or code in its name: %s → %s", async (description, product) => {
    const r = await client.callTool({ name: "find_products", arguments: { description } });
    const s = r.structuredContent as ProductResult;
    expect(s.abstained, text(r)).toBe(false);
    const hit = s.products.find((p) => p.name === product);
    expect(hit, JSON.stringify(s.products)).toBeTruthy();
    expect(hit!.matched_by).toContain("words");
    expect(s.products[0]!.name).toBe(product);
  });

  it("returns at most `limit` products, and at most 5", async () => {
    expect((await find(client, "something for washing dishes", 1)).products).toHaveLength(1);
    const r = await client.callTool({ name: "find_products", arguments: { description: "soap", limit: 6 } });
    expect(r.isError).toBe(true);
  });
});
