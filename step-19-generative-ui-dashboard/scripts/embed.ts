/**
 * npm run embed: loads a company's sales policies as passages with their
 * embeddings, and embeds its product descriptions (book lessons 19.13, F4).
 *
 *   npm run embed -- --org <orgId> --policies company-a      dev branches (.env)
 *   npm run embed -- --demo                                  the demo company's products, every dev database
 *   npm run embed:prod -- --org <orgId> --policies company-b live branches (.env.production)
 *   npm run embed:staging -- --org <orgId> --policies company-b  staging (.env.staging)
 *   npm run embed:prod -- --demo
 *   add --test to use the deterministic test embedder instead of bge-m3 (no token needed)
 *
 * Which database: the company's row in the D1 tenant directory (live D1 for
 * :prod, the local one otherwise) names its Hyperdrive binding, exactly as the
 * Worker's router does, so a dedicated company's passages land in its own
 * database. On the dev branches, where the local directory may not have the
 * company, pass --database <binding> yourself.
 *
 * Each document is REPLACED in one transaction: the document row gets a new
 * version, its old passages are deleted and the new ones inserted, so a search
 * never sees half of a document. It writes as the Neon owner role (like the
 * migrations), so it checks the company itself: it refuses a company that has
 * no sales data in the chosen database, which catches a wrong --database.
 *
 * bge-m3 is called through the Workers AI REST API with WORKERS_AI_ACCOUNT_ID
 * and WORKERS_AI_API_TOKEN from the git-ignored .env. The token is deliberately
 * NOT named CLOUDFLARE_API_TOKEN: Wrangler would pick that name up and use it
 * for deploys too.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type Embedder, testEmbedder, toPgVector } from "../src/embed.ts";
import { restEmbedder } from "./workers-ai.ts";
import { type PolicyDocument, splitPolicy } from "../src/policy.ts";
import { describeTarget, envFromArgs, ownerPool, ownerUrl, targetFor, tenantTargets, type Target } from "./db.ts";

const root = join(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
const option = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const live = flag("--prod");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// ── The embedder ─────────────────────────────────────────────────────────────

function embedder(): Embedder {
  if (flag("--test")) return testEmbedder;
  try {
    return restEmbedder();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

// ── Which database a company lives in ────────────────────────────────────────

const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The company's binding from the D1 tenant directory, or null if it isn't there. */
function bindingFromDirectory(orgId: string): string | null {
  // Step 18: with --env staging, the staging auth database (the one inside
  // env.staging in wrangler.jsonc) and Wrangler's --env staging.
  const staging = envFromArgs() === "staging";
  const names = [...readFileSync(join(root, "wrangler.jsonc"), "utf8").matchAll(/"database_name"\s*:\s*"([^"]+)"/g)].map((m) => m[1]!);
  const database = names.find((n) => n.includes("-staging-") === staging);
  if (!database) fail("Couldn't read the D1 database name from wrangler.jsonc.");
  // Wrangler with Node directly, no shell (a shell would split the SQL into words).
  const wrangler = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
  const out = execFileSync(
    process.execPath,
    [wrangler, "d1", "execute", database, live ? "--remote" : "--local", ...(staging ? ["--env", "staging"] : []), "--json", "--command",
      `SELECT "tier", "databaseBinding", "status" FROM "tenant" WHERE "orgId" = '${orgId}'`],
    { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" },
  );
  const rows = (JSON.parse(out) as Array<{ results: Array<{ tier: string; databaseBinding: string; status: string }> }>)[0]?.results ?? [];
  const row = rows[0];
  if (!row) return null;
  if (row.status !== "active") fail(`Company ${orgId} is ${row.status} in the tenant directory: nothing loaded.`);
  return row.databaseBinding;
}

function targetForCompany(orgId: string): Target {
  const fromDirectory = bindingFromDirectory(orgId);
  const given = option("--database");
  if (fromDirectory && given && given !== fromDirectory) {
    fail(`The tenant directory puts ${orgId} on ${fromDirectory}, not ${given}. Leave out --database.`);
  }
  const binding = fromDirectory ?? given;
  if (!binding) {
    fail(live
      ? `Company ${orgId} isn't in the live tenant directory.`
      : `Company ${orgId} isn't in the local tenant directory: pass --database HYPERDRIVE (shared) or --database HYPERDRIVE_ENTERPRISE.`);
  }
  if (!tenantTargets().some((t) => t.binding === binding)) fail(`wrangler.jsonc has no Hyperdrive binding ${binding}.`);
  return targetFor(binding);
}

// ── Loading ──────────────────────────────────────────────────────────────────

function readPolicies(set: string): PolicyDocument[] {
  if (!/^[a-z0-9-]{1,40}$/.test(set)) fail("--policies takes a folder name under policies/, e.g. company-a.");
  const dir = join(root, "policies", set);
  if (!existsSync(dir)) fail(`There is no policies/${set} folder.`);
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  if (files.length === 0) fail(`policies/${set} has no .md documents.`);
  return files.map((f) => splitPolicy(f.replace(/\.md$/, ""), readFileSync(join(dir, f), "utf8")));
}

async function load(target: Target, orgId: string, documents: PolicyDocument[], model: Embedder): Promise<void> {
  const pool = ownerPool(target);
  const client = await pool.connect();
  try {
    // The owner role skips row-level security, so check the company is really here.
    const { rows: [here] } = await client.query(`SELECT count(*)::int AS n FROM public.products WHERE org_id = $1`, [orgId]);
    if (here.n === 0) fail(`Company ${orgId} has no products in ${target.binding} (${describeTarget(ownerUrl(target))}). Wrong database?`);

    // Embed everything first, so a model failure changes nothing.
    const passageVectors = await Promise.all(documents.map((d) => model.embed(d.passages.map((p) => p.content))));
    const { rows: products } = await client.query<{ product_id: string; description: string }>(
      `SELECT product_id::text, description FROM public.products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id`,
      [orgId],
    );
    const productVectors = products.length ? await model.embed(products.map((p) => p.description)) : [];

    await client.query("BEGIN");
    for (const [i, doc] of documents.entries()) {
      await client.query(
        `INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, 'embed-script')
         ON CONFLICT (org_id, document_id) DO UPDATE
           SET title = EXCLUDED.title, version = public.policy_documents.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [orgId, doc.documentId, doc.title],
      );
      await client.query(`DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`, [orgId, doc.documentId]);
      for (const [j, p] of doc.passages.entries()) {
        await client.query(
          `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, $2, $3, $4, $5::vector, $6)`,
          [orgId, doc.documentId, p.line, p.content, toPgVector(passageVectors[i]![j]!), model.model],
        );
      }
      console.log(`  ${doc.documentId}: ${doc.passages.length} passages ("${doc.title}")`);
    }
    for (const [i, p] of products.entries()) {
      await client.query(
        `UPDATE public.products SET description_embedding = $3::vector, description_model = $4 WHERE org_id = $1 AND product_id = $2`,
        [orgId, p.product_id, toPgVector(productVectors[i]!), model.model],
      );
    }
    await client.query("COMMIT");
    console.log(`  products: ${products.length} descriptions embedded`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

const model = embedder();
console.log(`Embedding with ${model.model} into the ${live ? "LIVE" : "dev"} databases`);

if (flag("--demo")) {
  // The demo company exists in every tenant database: new companies copy its products (0011).
  for (const target of tenantTargets()) {
    console.log(`\n${target.binding}: demo`);
    await load(target, "demo", [], model);
  }
} else {
  const orgId = option("--org");
  const set = option("--policies");
  if (!orgId || !ORG_ID.test(orgId)) fail("Pass --org <orgId> (the company's id; `npm run tenant:show` lists them).");
  if (!set) fail("Pass --policies <folder>, e.g. --policies company-a.");
  const documents = readPolicies(set);
  const target = targetForCompany(orgId);
  console.log(`\n${target.binding}: ${orgId}, policies/${set}`);
  await load(target, orgId, documents, model);
}
console.log("\nDone.");
