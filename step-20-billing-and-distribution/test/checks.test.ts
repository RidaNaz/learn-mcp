/**
 * The QUERY CHECK and the ROLE CHECK (book lesson 19.12).
 *
 * Query check: reads the server's own source and SQL, and refuses
 *  - a statement on a business table that doesn't name its company as $1
 *    (row-level security would still hide other companies' rows, so ONLY this
 *    check notices the missing second lock);
 *  - a query that could run outside forTenant(): any database driver or
 *    `.query(` outside src/db.ts, or a tx.rows() whose SQL we can't check;
 *  - the company set for the whole connection instead of one transaction.
 *
 * Role check: reads the live catalog of the dev branch, and refuses a table
 * without forced row-level security, a policy without USING and WITH CHECK on
 * the company setting, a connector role that can skip the policies or change
 * the schema, TRUNCATE for any role, and SECURITY DEFINER functions or
 * non-invoker views the connector can reach.
 */
import { describe, expect, it } from "vitest";
import { COMPARISONS, QUESTIONS } from "../src/sales";
import { ORDER_SQL } from "../src/orders";
import { SETTINGS_SQL } from "../src/settings";
import { SEARCH_SQL } from "../src/search";
import { DOCUMENT_SQL } from "../src/documents";
import { PLAYBOOK_SQL } from "../src/playbook";
import { IMPORT_SQL } from "../src/imports";
import { REPORT_SQL } from "../src/reports";
import { OUTBOX_SQL } from "../src/outbox";
import { AUDIT_SQL } from "../src/audit";
import { BILLING_SQL } from "../src/billing";
import { BILLING_PERSISTENCE_SQL } from "../src/billing-persistence";
import { owner } from "./neon";

// The source files, as text (Vite's ?raw import), so the check runs inside the Workers runtime.
const sources = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });
const file = (name: string) => sources[`../src/${name}`]!;

const BUSINESS_TABLE = /\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:public\.|staging\.)?(?:categories|customers|products|orders|order_items|flat_sales|policy_documents|policy_passages|company_settings|company_playbook|event_outbox|audit_log|billing_accounts|billing_checkout_sessions|billing_stripe_customers|billing_webhook_events)\b/gi;
const COMPANY_PARAM = /\borg_id = \$1\b/g; // a table filtered to the caller's company
const SAME_COMPANY_JOIN = /\b\w+\.org_id = \w+\.org_id\b/g; // a table tied to one that is
const INSERTS_FOR_COMPANY = /\bVALUES \(\$1,|\bSELECT \$1,/g; // a row written for the caller's company
const count = (sql: string, re: RegExp) => sql.match(re)?.length ?? 0;

/**
 * Why a statement fails the query check, or null if it passes. Every use of a
 * business table needs its own company condition: `org_id = $1`, a join on
 * org_id to a table that has one, or an insert whose org_id is $1. Counting
 * them catches one forgotten WHERE even when other parts of the statement
 * (another branch of a UNION, a subquery) still name the company.
 */
function sqlProblem(sql: string): string | null {
  const tables = count(sql, BUSINESS_TABLE);
  if (/^\s*-- catalog/.test(sql)) return tables ? "marked catalog but reads a business table" : null;
  if (tables === 0) return null;
  if (count(sql, COMPANY_PARAM) === 0 && count(sql, INSERTS_FOR_COMPANY) === 0) return "never names its company as $1";
  const conditions = count(sql, COMPANY_PARAM) + count(sql, SAME_COMPANY_JOIN) + count(sql, INSERTS_FOR_COMPANY);
  if (conditions < tables) return `uses business tables ${tables} times but has only ${conditions} company condition(s)`;
  return null;
}

describe("query check", () => {
  it("found the server's source files", () => {
    expect(Object.keys(sources).map((k) => k.slice("../src/".length))).toEqual(expect.arrayContaining(["db.ts", "orders.ts", "sales.ts", "server.ts"]));
  });

  it("every named SQL statement names its company as $1", () => {
    const statements: Array<[string, string]> = [
      ...Object.entries(QUESTIONS).map(([k, q]) => [`QUESTIONS.${k}`, q.sql] as [string, string]),
      ...Object.entries(COMPARISONS).flatMap(([k, c]) => [[`COMPARISONS.${k}.flat`, c.flat], [`COMPARISONS.${k}.normalized`, c.normalized]] as Array<[string, string]>),
      ...Object.entries(ORDER_SQL).map(([k, sql]) => [`ORDER_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(SETTINGS_SQL).map(([k, sql]) => [`SETTINGS_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(SEARCH_SQL).map(([k, sql]) => [`SEARCH_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(DOCUMENT_SQL).map(([k, sql]) => [`DOCUMENT_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(PLAYBOOK_SQL).map(([k, sql]) => [`PLAYBOOK_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(IMPORT_SQL).map(([k, sql]) => [`IMPORT_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(REPORT_SQL).map(([k, sql]) => [`REPORT_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(OUTBOX_SQL).map(([k, sql]) => [`OUTBOX_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(AUDIT_SQL).map(([k, sql]) => [`AUDIT_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(BILLING_SQL).map(([k, sql]) => [`BILLING_SQL.${k}`, sql] as [string, string]),
      ...Object.entries(BILLING_PERSISTENCE_SQL).map(([k, sql]) => [`BILLING_PERSISTENCE_SQL.${k}`, sql] as [string, string]),
    ];
    const problems = statements.map(([name, sql]) => [name, sqlProblem(sql)]).filter(([, p]) => p);
    expect(problems).toEqual([]);
  });

  it("every tx.rows() call runs a checked statement: a named one, or an inline one that passes", () => {
    const problems: string[] = [];
    for (const [path, source] of Object.entries(sources)) {
      for (const match of source.matchAll(/\btx\.rows(?:<[^(]*?>)?\(\s*([^,)]+)/g)) {
        const arg = match[1]!.trim();
        if (arg.startsWith("`")) {
          const literal = source.slice(match.index! + match[0].length - match[1]!.length).match(/^`([^`]*)`/)?.[1] ?? "";
          const problem = sqlProblem(literal);
          if (problem) problems.push(`${path}: inline SQL ${problem}`);
        } else if (!/^(?:QUESTIONS\[\w+\]\.sql|c\.(?:flat|normalized)|ORDER_SQL\.\w+|SETTINGS_SQL\.\w+|SEARCH_SQL\.\w+|DOCUMENT_SQL\.\w+|PLAYBOOK_SQL\.\w+|IMPORT_SQL\.\w+|REPORT_SQL\.\w+|OUTBOX_SQL\.\w+|AUDIT_SQL\.\w+|BILLING_SQL\.\w+|BILLING_PERSISTENCE_SQL\.\w+|text)$/.test(arg)) {
          problems.push(`${path}: tx.rows(${arg}) runs SQL the check can't see`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("no query can run outside forTenant(): only src/db.ts talks to a database driver", () => {
    const offenders = Object.entries(sources)
      .filter(([path]) => !path.endsWith("/db.ts"))
      .filter(([, s]) => /from "pg"|@neondatabase\/serverless|new Client\(|\.query\(|\.connect\(\)/.test(s))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it("the company is set for one transaction only, in one place, as a parameter", () => {
    const all = Object.values(sources).join("\n");
    expect(all.match(/set_config\(/g)).toHaveLength(1);
    expect(file("db.ts")).toContain(`set_config('app.tenant_id', $1, true)`);
    expect(all).not.toMatch(/\bSET\s+(?:SESSION\s+)?app\.tenant_id/i);
  });
});

describe("role check", () => {
  const catalog = (text: string) => owner().query(text) as Promise<Array<Record<string, unknown>>>;

  it("forces row-level security on every table that holds company rows", async () => {
    const tables = await catalog(`
      SELECT n.nspname || '.' || c.relname AS t, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'r' AND n.nspname IN ('public', 'staging')
         AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
       ORDER BY 1`);
    expect(tables).toHaveLength(23); // step 8 added policy tables, later steps added company data, event and audit tables, and step 20 added billing tables
    expect(tables.filter((t) => !t.enabled || !t.forced).map((t) => t.t)).toEqual([]);
  });

  it("every table the connector can read has a policy for it with USING and WITH CHECK on the company setting", async () => {
    const rows = await catalog(`
      SELECT n.nspname || '.' || c.relname AS t,
             (SELECT count(*)::int FROM pg_policy p
               WHERE p.polrelid = c.oid
                 AND p.polroles = ARRAY['app_rw'::regrole::oid]
                 AND pg_get_expr(p.polqual, p.polrelid) = '(org_id = current_setting(''app.tenant_id''::text, true))'
                 AND pg_get_expr(p.polwithcheck, p.polrelid) = '(org_id = current_setting(''app.tenant_id''::text, true))') AS good_policies,
             (SELECT count(*)::int FROM pg_policy p
               WHERE p.polrelid = c.oid
                 AND (p.polroles @> ARRAY['app_rw'::regrole::oid] OR p.polroles = ARRAY[0::oid])) AS app_policies
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'r' AND n.nspname IN ('public', 'staging') AND has_table_privilege('app_rw', c.oid, 'SELECT')
       ORDER BY 1`);
    expect(rows.map((r) => r.t)).toEqual([
      "public.audit_log", "public.billing_accounts", "public.billing_checkout_sessions", "public.billing_stripe_customers", "public.billing_webhook_events", "public.categories", "public.company_playbook", "public.company_settings", "public.customers", "public.event_outbox", "public.import_rows", "public.imports", "public.order_items", "public.orders",
      "public.policy_documents", "public.policy_passages", "public.products", "public.sales_reports", "staging.flat_sales",
    ]);
    expect(rows.filter((r) => r.good_policies !== 1 || r.app_policies !== 1).map((r) => r.t)).toEqual([]);
  });

  it("the connector role can't skip the policies, change the schema or act as another role", async () => {
    const [role] = await catalog(`
      SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolinherit,
             (SELECT count(*)::int FROM pg_auth_members WHERE member = 'app_rw'::regrole) AS memberships,
             has_schema_privilege('app_rw', 'public', 'CREATE') OR has_schema_privilege('app_rw', 'staging', 'CREATE') AS can_create
        FROM pg_roles WHERE rolname = 'app_rw'`);
    expect(role).toEqual({
      rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false, rolinherit: false,
      memberships: 0, can_create: false,
    });
  });

  it("no role may TRUNCATE (it skips row-level security); the connector may only INSERT orders, settings, playbooks, policies, imports, reports, events and audit rows, DELETE only passages, and UPDATE only setting, playbook, document-title, import-status, report-progress and event-published columns", async () => {
    const rows = await catalog(`
      SELECT n.nspname || '.' || c.relname AS t,
             has_table_privilege('app_rw', c.oid, 'TRUNCATE') AS app_truncate,
             has_table_privilege(current_user, c.oid, 'TRUNCATE') AS owner_truncate,
             has_table_privilege('app_rw', c.oid, 'UPDATE') OR has_table_privilege('app_rw', c.oid, 'DELETE') AS app_changes,
             has_table_privilege('app_rw', c.oid, 'INSERT') AS app_inserts,
             has_any_column_privilege('app_rw', c.oid, 'UPDATE') AS app_updates_columns,
             coalesce(has_column_privilege('app_rw', c.oid, a.attnum, 'UPDATE'), false) AS app_updates_company
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
       WHERE c.relkind = 'r' AND n.nspname IN ('public', 'staging')
       ORDER BY 1`);
    expect(rows.filter((r) => r.app_truncate || r.owner_truncate).map((r) => r.t)).toEqual([]);
    // add_policy_document replaces a document's passages: delete, then insert. Nothing else may be deleted.
    expect(rows.filter((r) => r.app_changes).map((r) => r.t)).toEqual(["public.policy_passages"]);
    expect(rows.filter((r) => r.app_inserts).map((r) => r.t)).toEqual([
      "public.audit_log", "public.billing_accounts", "public.billing_checkout_sessions", "public.billing_stripe_customers", "public.billing_webhook_events", "public.company_playbook", "public.company_settings", "public.event_outbox", "public.import_rows", "public.imports", "public.order_items", "public.orders", "public.policy_documents", "public.policy_passages", "public.sales_reports",
    ]);
    // Settings and document titles can be changed column by column, but no row can ever be moved to another company.
    expect(rows.filter((r) => r.app_updates_columns).map((r) => r.t)).toEqual(["public.billing_accounts", "public.company_playbook", "public.company_settings", "public.event_outbox", "public.imports", "public.policy_documents", "public.sales_reports"]);
    expect(rows.filter((r) => r.app_updates_company).map((r) => r.t)).toEqual([]);
  });

  it("only the signed-webhook lookup is SECURITY DEFINER, with a fixed search path and a no-login, read-only owner", async () => {
    const definers = await catalog(`
      SELECT p.oid::regprocedure::text AS f, pg_get_userbyid(p.proowner) AS owner, p.proconfig
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'staging') AND p.prosecdef AND has_function_privilege('app_rw', p.oid, 'EXECUTE')`);
    expect(definers).toEqual([{
      f: "resolve_stripe_company(text,text)",
      owner: "stripe_billing_lookup",
      proconfig: ["search_path=pg_catalog, public"],
    }]);
    const [lookupRole] = await catalog(`
      SELECT rolcanlogin, rolsuper, rolbypassrls,
             has_table_privilege('stripe_billing_lookup', 'public.billing_checkout_sessions', 'SELECT') AS checkout_select,
             has_table_privilege('stripe_billing_lookup', 'public.billing_checkout_sessions', 'INSERT') AS checkout_insert,
             has_table_privilege('stripe_billing_lookup', 'public.billing_stripe_customers', 'SELECT') AS customer_select,
             has_table_privilege('stripe_billing_lookup', 'public.customers', 'SELECT') AS sales_select,
             has_schema_privilege('stripe_billing_lookup', 'public', 'CREATE') AS can_create
        FROM pg_roles WHERE rolname = 'stripe_billing_lookup'`);
    expect(lookupRole).toEqual({
      rolcanlogin: false,
      rolsuper: false,
      rolbypassrls: false,
      checkout_select: true,
      checkout_insert: false,
      customer_select: true,
      sales_select: false,
      can_create: false,
    });
    const views = await catalog(`
      SELECT n.nspname || '.' || c.relname AS v FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm') AND n.nspname IN ('public', 'staging')
         AND has_table_privilege('app_rw', c.oid, 'SELECT')
         AND (c.relkind = 'm' OR NOT coalesce('security_invoker=true' = ANY(c.reloptions), false))`);
    expect(views).toEqual([]);
  });
});
