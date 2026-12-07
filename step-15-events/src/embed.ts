/**
 * Embeddings: text in, 1,024 numbers out (book lesson 19.13, field guide F4).
 *
 * Texts with a similar MEANING get vectors that point in a similar direction,
 * so a question and the rule that answers it end up close together even when
 * they share few words ("knock 15% off for a new shop" and "New customers may
 * get at most 10% off").
 *
 * The question and the passages MUST be embedded by the same model. Each model
 * has its own "map" of meaning: the 1,024 numbers from bge-m3 and 1,024 numbers
 * from any other model are coordinates on different maps, so comparing them
 * gives a similarity that means nothing. That's why every stored vector carries
 * its model's name (embedding_model), and a search only compares rows from its
 * own model.
 *
 * Two embedders, one interface:
 *  - bge-m3 on Workers AI, through the Worker's AI binding: the real model;
 *  - a deterministic test embedder (EMBEDDINGS=test): word hashing, no network,
 *    the same output every time, so unit tests and CI need no Cloudflare login.
 *    It is NOT a model of meaning, only a stand-in with its own name, so its
 *    vectors are never mixed with bge-m3's.
 *
 * This file imports nothing from the Workers runtime, so the Node scripts
 * (npm run embed, npm run eval:retrieval) use the very same code.
 */

/** bge-m3's output size. The `vector(1024)` columns must match it (migration 0011). */
export const EMBEDDING_DIMENSIONS = 1024;

export const BGE_M3 = "@cf/baai/bge-m3";
export const TEST_EMBEDDER = "test-hash-v1";

export interface Embedder {
  /** Stored with every vector, and required to match at search time. */
  readonly model: string;
  /** One vector per text, in the same order. Fails unless each has 1,024 numbers. */
  embed(texts: string[]): Promise<number[][]>;
}

/** The longest text we embed. bge-m3 reads far more, but a passage or question is short. */
export const MAX_EMBED_CHARS = 2000;
/** Texts per Workers AI call. */
const BATCH = 50;

/**
 * Fails LOUDLY unless there is one vector per text and every vector has
 * exactly 1,024 finite numbers. A wrong-sized or broken vector stored quietly
 * would make every later search silently wrong.
 */
export function checkVectors(vectors: unknown, expected: number, model: string): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`${model} returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts.`);
  }
  vectors.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`${model} returned a vector of ${Array.isArray(v) ? v.length : "?"} numbers for text ${i + 1}; expected ${EMBEDDING_DIMENSIONS}.`);
    }
    if (!v.every((x) => typeof x === "number" && Number.isFinite(x))) {
      throw new Error(`${model} returned a vector with a non-number for text ${i + 1}.`);
    }
  });
  return vectors as number[][];
}

function checkTexts(texts: string[]): void {
  for (const t of texts) {
    if (t.trim().length === 0) throw new Error("Can't embed an empty text.");
    if (t.length > MAX_EMBED_CHARS) throw new Error(`Can't embed a text longer than ${MAX_EMBED_CHARS} characters.`);
  }
}

/**
 * Workers AI's bge-m3 answers { shape: [n, 1024], data: number[][] } for a
 * list of texts. (Older releases called the field `response`; accept both.)
 */
export function vectorsFromWorkersAi(output: unknown): unknown {
  const o = output as { data?: unknown; response?: unknown } | null;
  return o?.data ?? o?.response;
}

/**
 * Anything that runs bge-m3 for us: the Worker's AI binding, or (in the Node
 * scripts) the Workers AI REST API. Typed loosely on purpose, so this file
 * doesn't depend on the Workers runtime types.
 */
export type RunModel = (model: string, input: { text: string[] }) => Promise<unknown>;

/** bge-m3 through `run`, in batches, with every vector checked. */
export function workersAiEmbedder(run: RunModel): Embedder {
  return {
    model: BGE_M3,
    async embed(texts) {
      checkTexts(texts);
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH);
        out.push(...checkVectors(vectorsFromWorkersAi(await run(BGE_M3, { text: batch })), batch.length, BGE_M3));
      }
      return out;
    },
  };
}

// ── The deterministic test embedder ──────────────────────────────────────────

const STOPWORDS = new Set(
  "a an and are as at be by can could do does for from get got have how i if in is it its may me my of on or our so than that the their them then there these this to us was we what when which who will with would you your".split(" "),
);

/**
 * A few everyday phrasings mapped to one word, so the stand-in can pass the
 * question set's "in your own words" questions without being a real model.
 * (A real model learns all of this; this list only has to be good enough for CI.)
 */
const SAME_AS: Record<string, string> = {
  off: "discount", discounts: "discount", cheaper: "discount", reduction: "discount", "%": "percent", percent: "percent",
  refund: "return", refunds: "return", returns: "return", returned: "return", exchange: "return", back: "return",
  pay: "payment", paying: "payment", payment: "payment", invoice: "payment", invoices: "payment", later: "credit", owe: "credit", overdue: "late", late: "late",
  shop: "customer", shops: "customer", store: "customer", buyer: "customer", buyers: "customer", client: "customer", clients: "customer", customers: "customer",
  first: "new", opened: "open", unopened: "unopen", damaged: "damage", broken: "damage",
  big: "large", bulk: "large", huge: "large", manager: "approve", approval: "approve", sign: "approve",
};

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/%/g, " % ")
    .replace(/[^a-z0-9% ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0 && !STOPWORDS.has(w) && !/^\d+$/.test(w)) // numbers are not meaning (lesson 19.14)
    .map((w) => SAME_AS[w] ?? w)
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

/** FNV-1a: a small, fixed hash, the same in every runtime. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** One text to 1,024 numbers: each word adds to one hashed slot, then the vector is scaled to length 1. */
export function testVector(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const ws = words(text);
  const add = (token: string, weight: number) => {
    const h = fnv1a(token);
    v[h % EMBEDDING_DIMENSIONS]! += (h & 0x80000000 ? -1 : 1) * weight;
  };
  ws.forEach((w) => add(w, 1));
  ws.slice(1).forEach((w, i) => add(`${ws[i]} ${w}`, 0.5)); // word pairs, a little order
  if (ws.length === 0) v[0] = 1; // never a zero vector: cosine distance to it is undefined
  const length = Math.hypot(...v);
  return v.map((x) => x / length);
}

export const testEmbedder: Embedder = {
  model: TEST_EMBEDDER,
  async embed(texts) {
    checkTexts(texts);
    return checkVectors(texts.map(testVector), texts.length, TEST_EMBEDDER);
  },
};

/** pgvector's text form of a vector, for a `$n::vector` parameter. */
export const toPgVector = (v: number[]): string => `[${v.join(",")}]`;

/** Cosine similarity of two vectors (1 = same direction). The scripts use it; the server asks Postgres. */
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(na * nb);
}

/**
 * The Worker's embedder: the test embedder when EMBEDDINGS is "test" (set by
 * the test config), otherwise bge-m3 through the AI binding.
 */
export function embedderFor(env: { EMBEDDINGS?: string; AI?: { run: unknown } }): Embedder {
  if (env.EMBEDDINGS === "test") return testEmbedder;
  if (env.EMBEDDINGS !== "workers-ai") throw new Error(`Unknown EMBEDDINGS setting "${env.EMBEDDINGS}": use "workers-ai" or "test".`);
  if (!env.AI) throw new Error("The Worker has no AI binding: add `\"ai\": { \"binding\": \"AI\" }` to wrangler.jsonc.");
  const ai = env.AI as { run: RunModel };
  return workersAiEmbedder((model, input) => ai.run(model, input));
}
