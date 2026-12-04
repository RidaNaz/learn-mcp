/**
 * Embeddings and passages (step 8), with no network: the test embedder, the
 * size check every vector must pass, and one passage per numbered rule.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  BGE_M3, EMBEDDING_DIMENSIONS, TEST_EMBEDDER, checkVectors, cosineSimilarity, embedderFor, testEmbedder, testVector, workersAiEmbedder,
} from "../src/embed";
import { POLICY_LIMITS, PolicyFormatError, splitPolicy } from "../src/policy";
import aCredit from "../policies/company-a/credit-terms.md?raw";
import aDiscounts from "../policies/company-a/discounts.md?raw";
import aReturns from "../policies/company-a/returns.md?raw";
import bCredit from "../policies/company-b/credit-terms.md?raw";
import bDiscounts from "../policies/company-b/discounts.md?raw";
import bReturns from "../policies/company-b/returns.md?raw";

const ones = (n: number) => Array.from({ length: n }, () => 1);

describe("the embedder", () => {
  it("the tests use the deterministic test embedder, never the AI binding", () => {
    expect(embedderFor(env as never).model).toBe(TEST_EMBEDDER);
  });

  it("production uses bge-m3, and fails clearly without an AI binding or with an unknown setting", () => {
    expect(embedderFor({ EMBEDDINGS: "workers-ai", AI: { run: async () => ({}) } }).model).toBe(BGE_M3);
    expect(() => embedderFor({ EMBEDDINGS: "workers-ai" })).toThrow(/no AI binding/);
    expect(() => embedderFor({ EMBEDDINGS: "openai" })).toThrow(/Unknown EMBEDDINGS/);
  });

  it("the test embedder gives the same 1,024 numbers every time, scaled to length 1", async () => {
    const [a, b] = await testEmbedder.embed(["New customers get 10% off", "New customers get 10% off"]);
    expect(a).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(a).toEqual(b);
    expect(Math.hypot(...a!)).toBeCloseTo(1, 10);
    expect(Math.hypot(...testVector("the a of"))).toBeCloseTo(1, 10); // only stop words: still never a zero vector
  });

  it("puts a question nearer the rule that answers it than an unrelated rule", () => {
    const question = testVector("Can I give a new shop 15% off?");
    const discountRule = testVector("A new customer may get at most 10% off their first three orders.");
    const returnRule = testVector("A customer may return unopened goods within 14 days of delivery for a full refund.");
    expect(cosineSimilarity(question, discountRule)).toBeGreaterThan(cosineSimilarity(question, returnRule));
  });

  it("refuses empty and over-long texts", async () => {
    await expect(testEmbedder.embed([" "])).rejects.toThrow(/empty/);
    await expect(testEmbedder.embed(["x".repeat(2001)])).rejects.toThrow(/longer than/);
  });
});

describe("every vector is checked (it fails loudly, never stores a wrong one)", () => {
  it("accepts one 1,024-number vector per text", () => {
    expect(checkVectors([ones(1024), ones(1024)], 2, "m")).toHaveLength(2);
  });

  it.each([
    ["a vector of the wrong size", [ones(768)], 1, /768 numbers/],
    ["too few vectors", [ones(1024)], 2, /1 vectors for 2 texts/],
    ["no vectors at all", undefined, 1, /no vectors/],
    ["a non-number", [[...ones(1023), Number.NaN]], 1, /non-number/],
  ])("rejects %s", (_label, vectors, expected, message) => {
    expect(() => checkVectors(vectors, expected as number, "m")).toThrow(message as RegExp);
  });

  it("bge-m3 through the AI binding: batches of 50, and a wrong-sized answer fails", async () => {
    const calls: number[] = [];
    const good = workersAiEmbedder(async (model, { text }) => {
      expect(model).toBe(BGE_M3);
      calls.push(text.length);
      return { shape: [text.length, 1024], data: text.map(() => ones(1024)) };
    });
    expect(await good.embed(Array.from({ length: 120 }, (_, i) => `rule ${i}`))).toHaveLength(120);
    expect(calls).toEqual([50, 50, 20]);

    const wrong = workersAiEmbedder(async (_m, { text }) => ({ data: text.map(() => ones(384)) }));
    await expect(wrong.embed(["a rule"])).rejects.toThrow(/384 numbers/);
  });
});

describe("one passage per numbered rule", () => {
  it("splits a document into its rules, keeping each rule's number as its line", () => {
    const doc = splitPolicy("discounts", "# Discounts\n\n1. First rule.\n2. Second rule,\n   continued here.\n\n3. Third.");
    expect(doc).toEqual({
      documentId: "discounts",
      title: "Discounts",
      passages: [
        { line: 1, content: "First rule." },
        { line: 2, content: "Second rule, continued here." },
        { line: 3, content: "Third." },
      ],
    });
  });

  it.each([
    ["no numbered rules", "discounts", "# Discounts\nJust some text.", /No numbered rules/],
    ["a repeated rule number", "discounts", "# D\n1. a\n1. b", /appears twice/],
    ["no title", "discounts", "1. a", /title/],
    ["a bad document id", "Discounts!", "# D\n1. a", /document id/],
    ["a document that is too large", "discounts", `# D\n1. ${"x".repeat(POLICY_LIMITS.maxChars)}`, /limit is 8000/],
    ["too many rules", "discounts", `# D\n${Array.from({ length: 51 }, (_, i) => `${i + 1}. rule`).join("\n")}`, /51 rules/],
  ])("refuses %s with a clear message", (_label, id, text, message) => {
    expect(() => splitPolicy(id, text)).toThrow(PolicyFormatError);
    expect(() => splitPolicy(id, text)).toThrow(message);
  });

  it("the sample policies split cleanly, and the two companies' discount limits differ", () => {
    const docs = { aDiscounts, aReturns, aCredit, bDiscounts, bReturns, bCredit };
    for (const [name, text] of Object.entries(docs)) {
      expect(splitPolicy("doc", text).passages.length, name).toBeGreaterThanOrEqual(4);
    }
    expect(splitPolicy("discounts", aDiscounts).passages[0]!.content).toContain("at most 10% off");
    expect(splitPolicy("discounts", bDiscounts).passages[0]!.content).toContain("at most 5% off");
  });
});
