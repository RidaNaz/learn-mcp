/**
 * The migration runner: applies db/migrations/NNNN_name.sql in order, each
 * exactly once, and records it in public.schema_migrations, on EVERY tenant
 * database (TENANCY.md): the shared one and each dedicated one, so they all
 * stay on the same schema.
 *
 *   npm run db:migrate          every dev database (.env)
 *   npm run db:migrate:prod     every live database (.env.production)
 *   add -- --status             only show what has run and what is pending
 *   add -- --database <binding> only that database (e.g. HYPERDRIVE_ENTERPRISE)
 *
 * Rules it enforces:
 *  - the list of databases is every Hyperdrive binding in cloudflare.config.ts, and
 *    a missing owner URL for any of them stops the run BEFORE anything runs,
 *    so no tenant database is skipped by accident;
 *  - databases are migrated one after another, and the first failure stops
 *    the run, so a bad migration reaches at most one database;
 *  - each file runs inside one transaction: it applies completely or not at all;
 *  - an advisory lock stops two runs from migrating one database at the same time;
 *  - a file that was changed after it ran is an error (its checksum no longer
 *    matches): never edit an applied migration, write a new one instead.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describeTarget, ownerPool, ownerUrl, targetFromArgs, tenantTargets, type Target } from "./db.ts";

const dir = join(import.meta.dirname, "..", "db", "migrations");
const statusOnly = process.argv.includes("--status");

const files = readdirSync(dir)
  .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
  .sort();

const targets = process.argv.includes("--database") ? [targetFromArgs()] : tenantTargets();
for (const t of targets) ownerUrl(t); // fails now if any owner URL is missing

for (const target of targets) {
  console.log(`\n${target.binding}`);
  await migrate(target);
}

async function migrate(target: Target): Promise<void> {
  const pool = ownerPool(target);
  const client = await pool.connect();
  try {
    console.log(`Database: ${describeTarget(ownerUrl(target))}`);
    await client.query(`SELECT pg_advisory_lock(hashtext('stockroom-migrations'))`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version    text PRIMARY KEY,
        name       text NOT NULL,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ version: string; checksum: string }>(`SELECT version, checksum FROM public.schema_migrations`);
    const applied = new Map(rows.map((r) => [r.version, r.checksum]));

    let ran = 0;
    for (const file of files) {
      const version = file.slice(0, 4);
      const sql = readFileSync(join(dir, file), "utf8").replace(/\r\n?/g, "\n");
      const checksum = createHash("sha256").update(sql).digest("hex");

      if (applied.has(version)) {
        if (applied.get(version) !== checksum) {
          throw new Error(`${file} was changed after it was applied. Never edit an applied migration: add a new one.`);
        }
        console.log(`  ✓ ${file}`);
        continue;
      }
      if (statusOnly) {
        console.log(`  … ${file} (pending)`);
        continue;
      }

      process.stdout.write(`  → ${file} ... `);
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(`INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)`, [version, file, checksum]);
        await client.query("COMMIT");
        console.log("applied");
        ran++;
      } catch (error) {
        await client.query("ROLLBACK");
        console.log("FAILED (rolled back)");
        throw error;
      }
    }
    console.log(statusOnly ? "Status only: nothing was changed." : ran ? `Applied ${ran} migration(s).` : "Already up to date.");
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext('stockroom-migrations'))`).catch(() => {});
    client.release();
    await pool.end();
  }
}
