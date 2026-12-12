/**
 * Does search_sales_policy use a vector index? (step 8, prompt 8; book lesson 19.15)
 *
 *   npm run db:explain                    the dev shared database (.env)
 *   npm run db:explain -- --rows 20000    a bigger synthetic company
 *   add -- --database HYPERDRIVE_ENTERPRISE for the dedicated database
 *
 * It runs the server's REAL search query (SEARCH_SQL.policy from src/search.ts)
 * under EXPLAIN ANALYZE, in three situations:
 *
 *   1. today's data, as it is;
 *   2. today's data plus a synthetic company with --rows passages (random
 *      vectors), with no vector index: an exact search reads every row;
 *   3. the same, with the HNSW index of migration 0012.
 *
 * and prints each plan's shape, its time, and the table and index sizes.
 *
 * EVERYTHING runs in ONE transaction that is rolled back at the end, so the
 * database is left exactly as it was: no synthetic rows, no extra index. It
 * connects as the Neon owner role (it creates rows and an index), so it never
 * runs on the live branches: there is no :prod script for it.
 */
import { SEARCH_SQL } from "../src/search.ts";
import { describeTarget, ownerPool, ownerUrl, targetFromArgs } from "./db.ts";

const rowsArg = process.argv.indexOf("--rows");
const ROWS = rowsArg > 0 ? Number(process.argv[rowsArg + 1]) : 10_000;
if (!Number.isInteger(ROWS) || ROWS < 500 || ROWS > 50_000) throw new Error("--rows must be a whole number from 500 to 50000.");
const PER_DOCUMENT = 500; // a document holds at most 500 rules (line 1-500)
const SCALE_ORG = "explain-scale-test"; // never a real company id (those are 32 characters)

const target = targetFromArgs();
const pool = ownerPool(target);
const client = await pool.connect();

/** EXPLAIN ANALYZE the search for one company with one question vector; returns the plan text. */
async function explain(orgId: string, question: string, model: string): Promise<string[]> {
  const { rows } = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, COSTS OFF, SUMMARY ON) ${SEARCH_SQL.policy}`, [orgId, question, model, 3]);
  // The question vector is 1,024 numbers: print it as [vector].
  return rows.map((r) => r["QUERY PLAN"].replace(/'\[[^\]]*\]'/g, "'[vector]'"));
}

/** How many rows the search actually returns (the plan alone doesn't say). */
async function hits(orgId: string, question: string, model: string): Promise<number> {
  const { rows } = await client.query(SEARCH_SQL.policy, [orgId, question, model, 3]);
  return rows.length;
}

/** The one-line summary of a plan: which scans it used, and its execution time. */
function shape(plan: string[]): string {
  const scans = plan.filter((l) => /Scan|Sort/.test(l)).map((l) => l.trim().replace(/\s+\(actual.*$/, "").replace(/^->\s*/, ""));
  const time = plan.find((l) => l.startsWith("Execution Time"))?.replace("Execution Time: ", "") ?? "?";
  return `${scans.join(" | ")}  [${time}]`;
}

function show(title: string, plan: string[], returned: number, coldPlan?: string[]): void {
  console.log(`\n── ${title}`);
  if (coldPlan) console.log(`   (first run, cold cache: ${coldPlan.find((l) => l.startsWith("Execution Time")) ?? "?"}; the plan below is the second run)`);
  for (const line of plan) console.log(`   ${line}`);
  console.log(`   → ${shape(plan)}; returned ${returned} passage(s)`);
}

async function sizes(): Promise<{ table: number; index: number | null }> {
  const { rows } = await client.query<{ table: string; index: string | null }>(`
    SELECT pg_table_size('public.policy_passages')::text AS table,
           (SELECT pg_relation_size(to_regclass('public.policy_passages_embedding_hnsw')))::text AS index`);
  return { table: Number(rows[0]!.table), index: rows[0]!.index === null ? null : Number(rows[0]!.index) };
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

try {
  console.log(`Database: ${describeTarget(ownerUrl(target))} (owner role; everything below is rolled back)`);
  await client.query("BEGIN");
  await client.query("SET LOCAL statement_timeout = '300s'");

  // ── 1. Today's data ────────────────────────────────────────────────────────
  // The company with the most passages, and one of its own passages as the question.
  const { rows: real } = await client.query<{ org_id: string; model: string; n: number; question: string }>(`
    SELECT org_id, embedding_model AS model, count(*) OVER (PARTITION BY org_id)::int AS n, embedding::text AS question
      FROM public.policy_passages ORDER BY n DESC, org_id, document_id, line LIMIT 1`);
  if (real.length === 0) throw new Error("No policy passages yet: run `npm run embed` first.");
  const { org_id: orgId, model, question } = real[0]!;
  const { rows: total } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.policy_passages`);
  const already = (await sizes()).index !== null;
  console.log(`\nToday: ${total[0]!.n} passages in this database; searching one company's ${real[0]!.n} (${model}).`);
  if (already) console.log("The HNSW index already exists here (migration 0012); step 2 drops it inside the transaction.");
  show("1. Today's data", await explain(orgId, question, model), await hits(orgId, question, model));

  // ── 2. A big company, no vector index ─────────────────────────────────────
  if (already) await client.query("DROP INDEX public.policy_passages_embedding_hnsw");
  const documents = Math.ceil(ROWS / PER_DOCUMENT);
  await client.query(
    `INSERT INTO public.policy_documents (org_id, document_id, title, updated_by)
     SELECT $1, 'doc-' || d, 'Synthetic ' || d, 'explain-search' FROM generate_series(1, $2) AS d`,
    [SCALE_ORG, documents],
  );
  console.log(`\nInserting ${ROWS.toLocaleString()} synthetic passages (random 1,024-number vectors) for "${SCALE_ORG}"...`);
  let t = Date.now();
  // `WHERE g > 0` ties the inner random vector to each row, so every row gets its own.
  await client.query(
    `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, 'doc-' || ((g - 1) / $3 + 1), (g - 1) % $3 + 1, 'Synthetic rule ' || g,
            (SELECT array_agg(random() - 0.5) FROM generate_series(1, 1024) WHERE g > 0)::vector, $4
       FROM generate_series(1, $2) AS g`,
    [SCALE_ORG, ROWS, PER_DOCUMENT, model],
  );
  await client.query("ANALYZE public.policy_passages");
  console.log(`   done in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  const { rows: probe } = await client.query<{ v: string }>(`SELECT embedding::text AS v FROM public.policy_passages WHERE org_id = $1 LIMIT 1 OFFSET $2`, [SCALE_ORG, Math.floor(ROWS / 2)]);
  const bigQuestion = probe[0]!.v;
  const before = await sizes();
  // Each big search runs twice: the first reads pages from Neon storage (cold),
  // the second finds them in memory (warm), as a busy server mostly would.
  let cold = await explain(SCALE_ORG, bigQuestion, model);
  show(`2. ${ROWS.toLocaleString()} passages in one company, NO vector index`, await explain(SCALE_ORG, bigQuestion, model), await hits(SCALE_ORG, bigQuestion, model), cold);

  // ── 3. The same, with the HNSW index ──────────────────────────────────────
  t = Date.now();
  await client.query("CREATE INDEX policy_passages_embedding_hnsw ON public.policy_passages USING hnsw (embedding vector_cosine_ops)");
  const buildSeconds = (Date.now() - t) / 1000;
  await client.query("ANALYZE public.policy_passages");
  const after = await sizes();
  cold = await explain(SCALE_ORG, bigQuestion, model);
  show(`3. ${ROWS.toLocaleString()} passages in one company, WITH the HNSW index (built in ${buildSeconds.toFixed(1)} s)`, await explain(SCALE_ORG, bigQuestion, model), await hits(SCALE_ORG, bigQuestion, model), cold);

  // ── 4. The small company again, now beside the big one, with the index ───
  show("4. The small company, beside the big one, WITH the index", await explain(orgId, question, model), await hits(orgId, question, model));

  console.log("\n── Sizes (inside the transaction)");
  console.log(`   policy_passages table: ${mb(after.table)} for ${(ROWS + total[0]!.n).toLocaleString()} passages ≈ ${mb((before.table / (ROWS + total[0]!.n)) * 1000)} per 1,000`);
  console.log(`   HNSW index:            ${mb(after.index ?? 0)} ≈ ${mb(((after.index ?? 0) / (ROWS + total[0]!.n)) * 1000)} per 1,000`);
} finally {
  await client.query("ROLLBACK").catch(() => undefined);
  client.release();
  await pool.end();
  console.log("\nRolled back: the database is as it was.");
}
