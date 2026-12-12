/**
 * The retrieval RULES, shared by the server (src/search.ts) and the question
 * set (npm run eval:retrieval), so the eval measures exactly what the tools do:
 * the per-model thresholds, how many results count, and the cite-or-abstain
 * decision. No Workers-only imports, so Node runs it too.
 */
import { BGE_M3, TEST_EMBEDDER } from "./embed.ts";

/** How many passages a policy search returns at most ("found in the top three"). */
export const MAX_RESULTS = 3;
/** How many products find_products may return. */
export const MAX_PRODUCTS = 5;

/**
 * The lowest similarity that counts, per model. Each model spreads its scores
 * differently, so each has its own. Tuned with evals/retrieval.json; the
 * numbers behind each choice are in NOTES.md.
 */
export const THRESHOLDS: Record<string, { policy: number; product: number }> = {
  // bge-m3, from the question set: the expected passages scored 0.633-0.826 and
  // the off-topic questions' best 0.411-0.451. 0.55 sits in the middle of that
  // gap (0.10 above the off-topic, 0.08 below the weakest answer); 10/10 found
  // and 2/2 abstained anywhere from 0.50 to 0.60. Products: 0.5 (answers ~0.70).
  [BGE_M3]: { policy: 0.55, product: 0.5 },
  // The word-hashing stand-in scores far lower (it only sees shared words):
  // answers 0.15-0.65, off-topic questions 0.00-0.07.
  [TEST_EMBEDDER]: { policy: 0.15, product: 0.12 },
};

export function thresholdsFor(model: string): { policy: number; product: number } {
  const t = THRESHOLDS[model];
  if (!t) throw new Error(`No search threshold is set for the embedding model ${model}.`);
  return t;
}

/**
 * Cite or abstain. `nearest` is closest first (as pgvector's ORDER BY returns
 * it). Keeps at most `k` that reach the threshold; if none does, the search
 * abstains. `best` is the top similarity either way, to show why.
 */
export function selectHits<T extends { similarity: number }>(nearest: T[], threshold: number, k: number): { hits: T[]; best: number | null; abstained: boolean } {
  const hits = nearest.slice(0, k).filter((r) => r.similarity >= threshold);
  return { hits, best: nearest[0]?.similarity ?? null, abstained: hits.length === 0 };
}
