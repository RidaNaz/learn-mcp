/**
 * Search by meaning, inside one company (book lessons 19.13 to 19.15).
 *
 * The question is embedded with the SAME model that embedded the stored rows
 * (the embedder's name must match embedding_model), then pgvector returns the
 * nearest rows by cosine distance (`<=>`). Similarity = 1 - distance: 1 means
 * the same meaning, near 0 unrelated.
 *
 * The nearest row ALWAYS exists, even for "what's the weather?", so a result
 * counts only if its similarity reaches the model's THRESHOLD. Below it the
 * search ABSTAINS: no passages, and a message telling the model to say the
 * policies don't cover the question, rather than citing the closest wrong rule.
 *
 * Every query runs inside forTenant() (the company set for the transaction,
 * row-level security on) AND says `org_id = $1`: two locks, as everywhere.
 * The company is never an input: it comes from the verified token.
 */
import { toPgVector } from "./embed.ts";
import { citation } from "./policy.ts";
import { MAX_PRODUCTS, MAX_RESULTS, selectHits, thresholdsFor } from "./retrieval.ts";
import type { Tx } from "./db.ts";

// The thresholds and the cite-or-abstain rule live in src/retrieval.ts, shared with the question set.
export { MAX_PRODUCTS, MAX_RESULTS, THRESHOLDS, thresholdsFor } from "./retrieval.ts";

export const SEARCH_SQL = {
  /** The nearest passages of the company's policies, for one model. */
  policy: `
    SELECT p.document_id, d.title, p.line, p.content, (1 - (p.embedding <=> $2::vector))::float8 AS similarity
      FROM public.policy_passages p
      JOIN public.policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1 AND p.embedding_model = $3
     ORDER BY p.embedding <=> $2::vector
     LIMIT $4`,
  /** How many passages the company has: all of them, and those embedded by this model. */
  policyCount: `
    SELECT count(*)::int AS total, count(*) FILTER (WHERE embedding_model = $2)::int AS this_model
      FROM public.policy_passages
     WHERE org_id = $1`,
  /** The nearest products by their description, for one model. */
  products: `
    SELECT p.name, c.name AS category, p.list_price::float8 AS list_price, p.description,
           (1 - (p.description_embedding <=> $2::vector))::float8 AS similarity
      FROM public.products p
      JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_model = $3
     ORDER BY p.description_embedding <=> $2::vector
     LIMIT $4`,
  /**
   * Products whose NAME contains one of the request's code-like terms (sizes,
   * pack counts: "750ml", "5l", "6"), by Postgres full-text search. $2 is a
   * to_tsquery built by codeTerms() from [a-z0-9.] characters only.
   */
  productsByWords: `
    SELECT p.name, c.name AS category, p.list_price::float8 AS list_price, coalesce(p.description, '') AS description
      FROM public.products p
      JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND to_tsvector('simple', p.name) @@ to_tsquery('simple', $2)
     ORDER BY ts_rank(to_tsvector('simple', p.name), to_tsquery('simple', $2)) DESC, p.name
     LIMIT $3`,
} as const;

/**
 * The code-like terms of a request: words with a digit in them, such as
 * "750ml", "5L", "1.5L" or the 6 of "6-pack". Embeddings don't capture these
 * (a size isn't a meaning: lesson 19.14), so find_products also matches them
 * by words. Only [a-z0-9.] survives, so the result is a safe to_tsquery.
 */
export function codeTerms(text: string): string[] {
  const terms = (text.toLowerCase().match(/[a-z0-9.]*\d[a-z0-9.]*/g) ?? [])
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length > 0 && t.length <= 20);
  return [...new Set(terms)].slice(0, 5);
}

/** Reciprocal rank fusion's usual constant (lesson 19.14): a result's score is 1 / (60 + its place). */
const RRF_K = 60;

/** A search the server can't run as asked (for example, rows from another model): its message is for the model. */
export class SearchUnavailable extends Error {}

export interface PassageHit {
  document_id: string;
  title: string;
  line: number;
  /** "Discounts, rule 1": what the answer cites. */
  citation: string;
  content: string;
  similarity: number;
}

export interface PolicySearch {
  abstained: boolean;
  message: string;
  passages: PassageHit[];
  /** The best similarity found, even when it was too low (it shows why the search abstained). */
  best_similarity: number | null;
  threshold: number;
  model: string;
}

const round = (x: number) => Math.round(x * 1000) / 1000;

export const ABSTAIN_POLICY =
  "No passage of the company's sales policies is close enough to this question. Tell the user plainly that the sales policies don't cover it, and suggest they ask their manager. Don't answer it from general knowledge or guess a rule.";

/** Searches the company's policy passages with an already-embedded question. */
export async function searchPolicy(tx: Tx, orgId: string, model: string, question: number[]): Promise<PolicySearch> {
  const threshold = thresholdsFor(model).policy;
  const [count] = await tx.rows<{ total: number; this_model: number }>(SEARCH_SQL.policyCount, [orgId, model]);
  if (count!.total === 0) {
    return { abstained: true, message: "Your company has no sales policies loaded yet, so nothing can be cited. Tell the user, and suggest a company admin adds them with add_policy_document.", passages: [], best_similarity: null, threshold, model };
  }
  if (count!.this_model === 0) {
    // Comparing vectors from two different models would give meaningless scores.
    throw new SearchUnavailable("Your company's policies were embedded with a different model than the one searching now, so they can't be compared. A company admin must re-load them (npm run embed, or add_policy_document).");
  }
  const rows = await tx.rows<Omit<PassageHit, "citation">>(SEARCH_SQL.policy, [orgId, toPgVector(question), model, MAX_RESULTS]);
  const { hits, best, abstained } = selectHits(rows, threshold, MAX_RESULTS);
  const passages = hits.map((r) => ({ ...r, similarity: round(r.similarity), citation: citation(r.title, r.line) }));
  if (abstained) {
    return { abstained: true, message: ABSTAIN_POLICY, passages: [], best_similarity: best === null ? null : round(best), threshold, model };
  }
  return {
    abstained: false,
    message: "Answer only from these passages, and cite the one you use as its document and rule, e.g. \"(Discounts, rule 1)\". If they don't settle the question, say so.",
    passages,
    best_similarity: round(best!),
    threshold,
    model,
  };
}

export interface ProductHit {
  name: string;
  category: string;
  list_price: number;
  description: string;
  /** Similarity of meaning; null if the product came only from matching a code or size by words. */
  similarity: number | null;
  /** Which search found it: by meaning, by words (a code or size in its name), or both. */
  matched_by: Array<"meaning" | "words">;
}

type ProductRow = Omit<ProductHit, "similarity" | "matched_by">;

export interface ProductSearch {
  abstained: boolean;
  message: string;
  products: ProductHit[];
  best_similarity: number | null;
  threshold: number;
  model: string;
}

/**
 * Searches the company's products HYBRID (lesson 19.14): by meaning (the
 * description's embedding, above the threshold) and by words (code-like terms
 * of `text` in the product name), merged by reciprocal rank fusion. The
 * question set showed meaning alone misses sizes such as "750ml" (NOTES.md).
 */
export async function searchProducts(tx: Tx, orgId: string, model: string, request: number[], text: string, limit: number): Promise<ProductSearch> {
  const threshold = thresholdsFor(model).product;
  const rows = await tx.rows<ProductRow & { similarity: number }>(SEARCH_SQL.products, [orgId, toPgVector(request), model, MAX_PRODUCTS]);
  const { hits, best } = selectHits(rows, threshold, MAX_PRODUCTS);
  const terms = codeTerms(text);
  const byWords = terms.length ? await tx.rows<ProductRow>(SEARCH_SQL.productsByWords, [orgId, terms.join(" | "), MAX_PRODUCTS]) : [];

  // Fuse the two ranked lists: each list adds 1 / (60 + place) to a product's score.
  const fused = new Map<string, { row: ProductRow; score: number; matched_by: Array<"meaning" | "words"> }>();
  const add = (list: ProductRow[], how: "meaning" | "words") =>
    list.forEach((row, i) => {
      const entry = fused.get(row.name) ?? { row, score: 0, matched_by: [] };
      entry.score += 1 / (RRF_K + i + 1);
      entry.matched_by.push(how);
      fused.set(row.name, entry);
    });
  add(hits, "meaning");
  add(byWords, "words");
  const similarityOf = new Map(rows.map((r) => [r.name, r.similarity]));
  // On a tie, a product whose NAME has the asked-for size or code wins: that's
  // more exact than a near meaning. Then the closer meaning.
  const byWordsFirst = (e: { matched_by: string[] }) => (e.matched_by.includes("words") ? 1 : 0);
  const products: ProductHit[] = [...fused.values()]
    .sort((a, b) => b.score - a.score || byWordsFirst(b) - byWordsFirst(a) || (similarityOf.get(b.row.name) ?? 0) - (similarityOf.get(a.row.name) ?? 0))
    .slice(0, Math.min(Math.max(limit, 1), MAX_PRODUCTS))
    .map(({ row, matched_by }) => {
      const s = similarityOf.get(row.name);
      return { name: row.name, category: row.category, list_price: row.list_price, description: row.description, similarity: s === undefined ? null : round(s), matched_by };
    });

  if (products.length === 0) {
    return {
      abstained: true,
      message: rows.length === 0
        ? "Your company's product descriptions haven't been embedded yet, so they can't be searched by meaning. Use list_orders or get_sales_summary to find products by name."
        : "No product in your company's catalog is close enough to that description. Tell the user you don't sell anything that matches; don't suggest products from general knowledge.",
      products: [],
      best_similarity: best === null ? null : round(best),
      threshold,
      model,
    };
  }
  return {
    abstained: false,
    message: "Products from your company's catalog, best match first (found by meaning, by a code or size in the name, or both). Name them as listed.",
    products,
    best_similarity: best === null ? null : round(best),
    threshold,
    model,
  };
}
