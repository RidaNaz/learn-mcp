/**
 * Step 16: the audit trail. Who called which tool, for which company, when,
 * and with what outcome. It sits in Neon (migration 0019) under forced RLS,
 * like every business table, so one company can never read another's trail.
 *
 * The table is append-only for the server: app_rw may INSERT and SELECT, never
 * UPDATE or DELETE. A row has no arguments, results, names, emails or tokens,
 * only ids, the tool, a fixed outcome word and the time.
 */
import type { Tx } from "./db";
import type { TenantContext } from "./tenant";
import { REFUSED } from "./confirm";

export const AUDIT_OUTCOMES = [
  "ok",
  "error",
  "failed",
  "forbidden",
  "rate_limited",
  "confirmation_asked",
  "confirmation_refused",
  "cancelled",
] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

/** Outcomes worth a row even for a read-only tool. */
export const REFUSALS: ReadonlySet<AuditOutcome> = new Set(["forbidden", "rate_limited", "confirmation_refused"]);

export const AUDIT_SQL = {
  insert: `INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome) VALUES ($1, $2, $3, $4, $5)`,
} as const;

/** Reads a tool result's outcome from its shape, never from the data in it. */
export function auditOutcome(result: unknown): AuditOutcome {
  const r = (result ?? {}) as { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown>; inputRequests?: unknown; resultType?: string };
  if (r.inputRequests !== undefined || r.resultType === "input_required") return "confirmation_asked";
  const text = r.content?.[0]?.text ?? "";
  if (r.isError) {
    if (text === REFUSED) return "confirmation_refused";
    if (text.startsWith("Forbidden")) return "forbidden";
    return "error";
  }
  if (r.structuredContent?.needsConfirmation === true) return "confirmation_asked";
  if (r.structuredContent?.cancelled === true) return "cancelled";
  return "ok";
}

export async function recordAudit(tx: Tx, tenant: TenantContext, tool: string, outcome: AuditOutcome): Promise<void> {
  await tx.rows(AUDIT_SQL.insert, [tenant.orgId, tenant.userId, tenant.requestId, tool, outcome]);
}
