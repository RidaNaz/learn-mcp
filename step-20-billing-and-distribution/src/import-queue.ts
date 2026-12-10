/**
 * The queue consumers for order imports (step 12). Same Worker as /mcp: the
 * queue() handler in index.ts hands each batch here.
 *
 * For every message of the order-imports queue:
 *  1. Check its shape. A malformed message can never succeed: log and ack it.
 *  2. Re-check the tenant envelope in D1 NOW (checkEnvelope): the user who
 *     started the import must still be a member of the company, the company
 *     open, and the user still an ADMIN (only admins may import). If not, the
 *     import is marked refused with the reason, and this and every later
 *     message of it writes nothing. The role captured when the import began
 *     is never trusted.
 *  3. In ONE forTenant() transaction for the envelope's company (so row-level
 *     security applies): the import must exist in THAT company, still be
 *     running, and have been started by that user; then importRows() writes
 *     the rows idempotently.
 *  4. ack on success. On an error that may pass (Neon or Hyperdrive briefly
 *     unreachable) retry with a growing delay; after max_retries the queue
 *     moves the message to the dead-letter queue.
 *
 * The dead-letter consumer marks each of its messages' rows failed, so an
 * import whose messages ran out of retries still finishes.
 *
 * The company always comes from the envelope (set from the verified token by
 * bulk_import_orders), never from the CSV.
 */
import { importMessage, importRows, failMessageRows, findImport, stopImport, type ImportMessage } from "./imports";
import type { SalesDb } from "./db";
import { checkEnvelope, companyDatabase, type TenantContext } from "./tenant";
import { logEvent } from "./log";
import { planCovers, planForCompanyDuringWork } from "./billing";

/**
 * What the consumers need, handed in by index.ts. The consumers never use the
 * tenant router themselves: index.ts stays the one file that turns a company
 * into a database (router.test.ts checks this), for the queue as for /mcp.
 */
export interface ConsumerDeps {
  /** The auth database (D1): memberships, roles, the tenant directory. */
  db: D1Database;
  /** The tenant router: this company's business database. */
  databaseFor: (company: Pick<TenantContext, "tier" | "databaseBinding">) => SalesDb;
}

/** Who may import orders. */
export const IMPORT_ROLE = "admin";

/** Seconds before retry n (1, 2, 3): 10 s, 30 s, 90 s. */
export const retryDelay = (attempts: number) => 10 * 3 ** Math.max(0, attempts - 1);

/** What happened to one message, for the log line and the tests. */
export type MessageOutcome =
  | { kind: "written"; imported: number; failed: number; skipped: number }
  | { kind: "refused"; reason: string }
  | { kind: "dropped"; reason: string }
  | { kind: "retry"; reason: string };

/** Records that an import was refused, as the company (no user is acting). */
async function refuseImport(deps: ConsumerDeps, message: ImportMessage, reason: string): Promise<void> {
  const company = await companyDatabase(deps.db, message.envelope.orgId);
  if (!company) return; // the company itself is gone: nothing to record it in
  await deps.databaseFor(company).forTenant(message.envelope, (tx) => stopImport(tx, message.envelope.orgId, message.importId, "refused", reason));
}

/** Handles ONE order-imports message. Never throws: every outcome is explicit. */
export async function handleImportMessage(deps: ConsumerDeps, body: unknown): Promise<MessageOutcome> {
  const parsed = importMessage.safeParse(body);
  if (!parsed.success) return { kind: "dropped", reason: "malformed message" };
  const message = parsed.data;
  const { envelope } = message;

  try {
    // 2. Authority at run time, from D1, for this message.
    const checked = await checkEnvelope(deps.db, envelope);
    if (!checked.ok || checked.tenant.role !== IMPORT_ROLE) {
      const reason = !checked.ok
        ? `Stopped: the user who started this import can no longer act for the company (${checked.reason}). Rows already imported stay; the rest were not imported.`
        : `Stopped: the user who started this import is no longer a company admin, and only admins may import orders. Rows already imported stay; the rest were not imported.`;
      await refuseImport(deps, message, reason);
      return { kind: "refused", reason: checked.ok ? "not_admin" : checked.reason };
    }
    const tenant: TenantContext = checked.tenant;

    // 3. One transaction, scoped to the envelope's company.
    const result = await deps.databaseFor(tenant).forTenant(tenant, async (tx) => {
      const record = await findImport(tx, tenant.orgId, message.importId);
      if (!record) return { kind: "dropped", reason: "no such import in this company" } as const;
      if (record.started_by !== tenant.userId) return { kind: "dropped", reason: "import started by another user" } as const;
      if (record.status !== "running") return { kind: "dropped", reason: `import ${record.status}` } as const;
      const currentPlan = await planForCompanyDuringWork(tx, tenant.orgId);
      if (!planCovers(currentPlan, message.planAtStart)) {
        const reason = `Stopped: the company changed from the ${message.planAtStart} plan to ${currentPlan} while this import was queued. Rows already imported stay; the rest were not imported.`;
        await stopImport(tx, tenant.orgId, message.importId, "refused", reason);
        return { kind: "refused", reason: "plan_downgraded" } as const;
      }
      return { kind: "written", ...(await importRows(tx, tenant.orgId, message)) } as const;
    });
    return result;
  } catch (error) {
    // A company with no usable database (NoTenantDatabase) won't heal by
    // retrying soon either, but it is an operator problem, so the retries and
    // the dead-letter queue handle it like any other failure.
    const reason = error instanceof Error ? error.message : String(error);
    return { kind: "retry", reason };
  }
}

/** The order-imports queue: one message at a time, each acked or retried on its own. */
export async function consumeImports(batch: MessageBatch<unknown>, deps: ConsumerDeps): Promise<void> {
  for (const msg of batch.messages) {
    const outcome = await handleImportMessage(deps, msg.body);
    const body = msg.body as Partial<ImportMessage> | undefined;
    logEvent(
      { event: "import_message", orgId: body?.envelope?.orgId, userId: body?.envelope?.userId, requestId: body?.envelope?.requestId, importId: body?.importId, attempts: msg.attempts, ...outcome },
      outcome.kind === "retry" || outcome.kind === "dropped" ? "error" : "log",
    );
    if (outcome.kind === "retry") msg.retry({ delaySeconds: retryDelay(msg.attempts) });
    else msg.ack();
  }
}

export const DEAD_LETTER_REASON = "Couldn't be processed after several tries (the database was unavailable). Import this row again.";

/** Handles ONE dead-lettered message: its rows that aren't recorded become failed. */
export async function handleDeadLetter(deps: ConsumerDeps, body: unknown): Promise<MessageOutcome> {
  const parsed = importMessage.safeParse(body);
  if (!parsed.success) return { kind: "dropped", reason: "malformed message" };
  const message = parsed.data;
  try {
    const company = await companyDatabase(deps.db, message.envelope.orgId);
    if (!company) return { kind: "dropped", reason: "company not set up" };
    // Bookkeeping for the company, not an act for the user: it records only
    // that these rows were NOT imported, so it needs no membership check.
    const written = await deps.databaseFor(company).forTenant(message.envelope, async (tx) => {
      const record = await findImport(tx, message.envelope.orgId, message.importId);
      if (!record || record.status !== "running") return false;
      await failMessageRows(tx, message.envelope.orgId, message, DEAD_LETTER_REASON);
      return true;
    });
    return written ? { kind: "written", imported: 0, failed: message.rows.length, skipped: 0 } : { kind: "dropped", reason: "no such import in this company" };
  } catch (error) {
    return { kind: "retry", reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function consumeDeadLetters(batch: MessageBatch<unknown>, deps: ConsumerDeps): Promise<void> {
  for (const msg of batch.messages) {
    const outcome = await handleDeadLetter(deps, msg.body);
    const body = msg.body as Partial<ImportMessage> | undefined;
    logEvent({ event: "import_dead_letter", orgId: body?.envelope?.orgId, importId: body?.importId, attempts: msg.attempts, ...outcome }, "error");
    if (outcome.kind === "retry") msg.retry({ delaySeconds: retryDelay(msg.attempts) });
    else msg.ack();
  }
}
