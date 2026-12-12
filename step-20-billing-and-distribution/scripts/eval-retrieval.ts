/**
 * npm run eval:retrieval: measures retrieval with the fixed question set in
 * evals/retrieval.json (book lesson 19.16).
 *
 *   npm run eval:retrieval                 bge-m3 (the real model), report only
 *   npm run eval:retrieval -- --test       the deterministic test embedder (no network: CI)
 *   add --check   fail (exit 1) if either number drops below evals/baseline.json for this model
 *   add --record  write this run's numbers into evals/baseline.json for this model
 *   add --sweep   also show both numbers at other thresholds, to tune the threshold
 *
 * Two numbers:
 *  - found in the top three: the expected rule is among the (at most three)
 *    passages the search would return, out of the 10 answerable questions;
 *  - correct abstentions: the search abstained on the off-topic questions, out of 2.
 * An answerable question the search abstains on is a MISS, not an abstention.
 *
 * It runs the SAME splitting (src/policy.ts), the same embedder and the same
 * cite-or-abstain rule and thresholds (src/retrieval.ts) as the server. Only
 * the nearest-neighbour step is done here in memory instead of by pgvector:
 * without an index pgvector's `<=>` search is exact, so it returns the same
 * order, and the eval needs no database or secrets in CI.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Embedder, cosineSimilarity, testEmbedder } from "../src/embed.ts";
import { splitPolicy } from "../src/policy.ts";
import { MAX_RESULTS, selectHits, thresholdsFor } from "../src/retrieval.ts";
import { restEmbedder } from "./workers-ai.ts";

interface Question { id: string; company: string; question: string; expect: "abstain" | { document: string; line: number } }
interface Score { found_in_top3: number; answerable: number; correct_abstentions: number; off_topic: number }

const root = join(import.meta.dirname, "..");
const flag = (name: string) => process.argv.includes(name);
const set = JSON.parse(readFileSync(join(root, "evals", "retrieval.json"), "utf8")) as { questions: Question[] };
const baselineFile = join(root, "evals", "baseline.json");

const model: Embedder = flag("--test") ? testEmbedder : restEmbedder();
const threshold = thresholdsFor(model.model).policy;

// ── Embed every passage of each company's policies, and every question ──────

interface Passage { document: string; line: number; content: string; vector: number[] }
const passagesOf = new Map<string, Passage[]>();
for (const company of new Set(set.questions.map((q) => q.company))) {
  const dir = join(root, "policies", company);
  const rules = readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .flatMap((f) => splitPolicy(f.replace(/\.md$/, ""), readFileSync(join(dir, f), "utf8")).passages.map((p) => ({ document: f.replace(/\.md$/, ""), ...p })));
  const vectors = await model.embed(rules.map((r) => r.content));
  passagesOf.set(company, rules.map((r, i) => ({ ...r, vector: vectors[i]! })));
}
const questionVectors = await model.embed(set.questions.map((q) => q.question));

/** Each question's passages, nearest first, with their similarity (what pgvector's ORDER BY gives). */
const ranked = set.questions.map((q, i) =>
  passagesOf
    .get(q.company)!
    .map((p) => ({ document: p.document, line: p.line, similarity: cosineSimilarity(questionVectors[i]!, p.vector) }))
    .sort((a, b) => b.similarity - a.similarity),
);

function score(at: number): Score & { rows: Array<{ q: Question; ok: boolean; got: string; best: number }> } {
  const s = { found_in_top3: 0, answerable: 0, correct_abstentions: 0, off_topic: 0 };
  const rows = set.questions.map((q, i) => {
    const { hits, best, abstained } = selectHits(ranked[i]!, at, MAX_RESULTS);
    let ok: boolean;
    if (q.expect === "abstain") {
      s.off_topic++;
      ok = abstained;
      if (ok) s.correct_abstentions++;
    } else {
      s.answerable++;
      const e = q.expect;
      ok = hits.some((h) => h.document === e.document && h.line === e.line);
      if (ok) s.found_in_top3++;
    }
    const got = abstained ? "abstained" : hits.map((h) => `${h.document}#${h.line}`).join(", ");
    return { q, ok, got, best: best ?? 0 };
  });
  return { ...s, rows };
}

// ── Report ───────────────────────────────────────────────────────────────────

const result = score(threshold);
console.log(`Retrieval question set: ${set.questions.length} questions, model ${model.model}, threshold ${threshold}\n`);
for (const r of result.rows) {
  const want = r.q.expect === "abstain" ? "abstain" : `${r.q.expect.document}#${r.q.expect.line}`;
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.q.id}  best ${r.best.toFixed(3)}  want ${want.padEnd(15)} got ${r.got}`);
  console.log(`      ${r.q.question}`);
}
console.log(`\nFound in the top three: ${result.found_in_top3} of ${result.answerable}`);
console.log(`Correct abstentions:    ${result.correct_abstentions} of ${result.off_topic}`);

if (flag("--sweep")) {
  // Where the threshold could go: the expected passage's own similarity for answerable
  // questions, and the best similarity of off-topic ones. A good threshold sits in the gap.
  const expected = set.questions.flatMap((q, i) =>
    q.expect === "abstain" ? [] : [ranked[i]!.find((p) => p.document === (q.expect as { document: string }).document && p.line === (q.expect as { line: number }).line)!.similarity],
  );
  const offTopic = set.questions.flatMap((q, i) => (q.expect === "abstain" ? [ranked[i]![0]!.similarity] : []));
  console.log(`\nExpected passages scored ${Math.min(...expected).toFixed(3)} to ${Math.max(...expected).toFixed(3)}; off-topic questions' best ${Math.min(...offTopic).toFixed(3)} to ${Math.max(...offTopic).toFixed(3)}.`);
  console.log("\nthreshold  found  abstained");
  for (let t = 0.05; t <= 0.8001; t += 0.05) {
    const s = score(Math.round(t * 100) / 100);
    console.log(`  ${t.toFixed(2)}     ${String(s.found_in_top3).padStart(2)}/${s.answerable}    ${s.correct_abstentions}/${s.off_topic}${Math.abs(t - threshold) < 1e-9 ? "   <- current" : ""}`);
  }
}

const baseline = (existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, "utf8")) : {}) as Record<string, { found_in_top3: number; correct_abstentions: number; threshold: number }>;

if (flag("--record")) {
  baseline[model.model] = { found_in_top3: result.found_in_top3, correct_abstentions: result.correct_abstentions, threshold };
  writeFileSync(baselineFile, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`\nRecorded the baseline for ${model.model} in evals/baseline.json.`);
}

if (flag("--check")) {
  const b = baseline[model.model];
  if (!b) {
    console.error(`\nNo baseline for ${model.model} in evals/baseline.json: run with --record first.`);
    process.exit(1);
  }
  const drops = [
    result.found_in_top3 < b.found_in_top3 ? `found in the top three dropped from ${b.found_in_top3} to ${result.found_in_top3}` : "",
    result.correct_abstentions < b.correct_abstentions ? `correct abstentions dropped from ${b.correct_abstentions} to ${result.correct_abstentions}` : "",
  ].filter(Boolean);
  if (drops.length) {
    console.error(`\nRETRIEVAL GOT WORSE: ${drops.join("; ")}.`);
    process.exit(1);
  }
  console.log(`\nNo drop against the baseline (${b.found_in_top3} found, ${b.correct_abstentions} abstentions).`);
}
