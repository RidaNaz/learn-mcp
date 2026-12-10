/**
 * The ONLY door to the sales database (book lessons 19.8 and 19.9).
 *
 *  - The Worker reaches Neon through Cloudflare Hyperdrive, which keeps a pool
 *    of warm connections next to the database, with the standard `pg` driver.
 *    Locally (`wrangler dev`, tests) the same binding connects straight to the
 *    dev branch.
 *  - It connects as app_rw (migration 0008): no BYPASSRLS, can't change the
 *    schema, can only insert orders.
 *  - Every query runs inside forTenant(), which opens ONE transaction, sets the
 *    company for that transaction only, runs the tool's queries and commits.
 *    The row-level security policies (migration 0009) read that setting, so
 *    even a query that forgot its `org_id = $1` only sees this company's rows.
 *  - A `Tx` can only be obtained from forTenant(), and every query function
 *    takes one. TypeScript alone can't stop someone opening their own `pg`
 *    connection elsewhere (planted bug 3 did, see NOTES.md), so the query
 *    check in test/checks.test.ts refuses any database driver outside this file.
 */
import { Client } from "pg";
import type { TenantContext } from "./tenant";
import { errorSummary, logEvent } from "./log";
import { inSpan } from "./trace";

export type Row = Record<string, unknown>;

declare const txBrand: unique symbol;
/** A transaction already scoped to one company. Only forTenant() makes one. */
export interface Tx {
  readonly [txBrand]: true;
  /** Runs one parameterised statement ($1, $2 …) and returns its rows. */
  rows<T extends object = Row>(text: string, params?: readonly unknown[]): Promise<T[]>;
}

export interface SalesDb {
  /**
   * Runs `work` in one transaction for the company in `tenant` (from the
   * verified token, never from tool input). Read tools pass readOnly, so even
   * a bug in them can't write.
   */
  forTenant<T>(tenant: Pick<TenantContext, "orgId" | "requestId">, work: (tx: Tx) => Promise<T>, options?: { readOnly?: boolean }): Promise<T>;
}

/**
 * One transaction on an open connection: BEGIN, set the company for THIS
 * transaction only (`true` = local), run the work, COMMIT (or ROLLBACK on any
 * error). After it ends, the connection carries no company, which the
 * shared-connection test checks 200 times in a row.
 */
export async function inTenantTransaction<T>(client: Client, orgId: string, work: (tx: Tx) => Promise<T>, readOnly = false): Promise<T> {
  if (!orgId) throw new Error("forTenant needs a company.");
  await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
  try {
    // The company goes in as a parameter, never pasted into the SQL text.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const tx = {
      rows: async <R extends object>(text: string, params: readonly unknown[] = []) => (await client.query<R & Row>(text, [...params])).rows,
    } as Tx;
    const result = await work(tx);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

/**
 * The database for one request. Hyperdrive does the pooling, so each tool call
 * opens a cheap connection to Hyperdrive (not to Neon) and closes it after.
 */
export function salesDb(connectionString: string): SalesDb {
  return {
    async forTenant(tenant, work, options = {}) {
      const client = new Client({ connectionString });
      // A connection error must not crash the request; log only the message, no rows.
      // Step 17: once we are closing the connection (the transaction has already
      // committed or rolled back), the Workers socket closing fires "This socket
      // has been closed". That is not a failure, and logging it at error level
      // sent readers of the logs after a problem that wasn't there (7 Dec trace).
      let closing = false;
      client.on("error", (error) => {
        if (closing) return;
        logEvent({ event: "db_connection_error", requestId: tenant.requestId, orgId: tenant.orgId, message: errorSummary(error) }, "error");
      });
      // Step 17: one span per transaction (connect, BEGIN, the work, COMMIT), so a
      // slow tool call shows whether the time went to the database.
      return inSpan("db.transaction", { orgId: tenant.orgId, requestId: tenant.requestId, readOnly: options.readOnly ?? false }, async () => {
        await client.connect();
        try {
          return await inTenantTransaction(client, tenant.orgId, work, options.readOnly ?? false);
        } finally {
          closing = true;
          await client.end().catch(() => {});
        }
      });
    },
  };
}
