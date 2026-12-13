/**
 * The wait the shop asked for: a partner who may not reply for a day, and
 * cartons that were promised for tomorrow (phase F).
 *
 * approve_purchase_order and receive_delivery already record the decision and
 * what arrived. This Workflow only waits, then either closes when the tool
 * sends the event, or writes one reminder if a day passes. Before that write
 * it reads the starter's membership and role from D1 again. If they were
 * removed or demoted, it stops and writes nothing.
 */
import { z } from "zod";
import type { WorkflowStep } from "cloudflare:workers";
import { recordAudit } from "./audit";
import type { TenantDb } from "./db";
import { checkEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

export const FOLLOW_EVENT = "order-followed-up";
/** One day, the wait the owner described ("sometimes he doesn't reply for a day"). */
export const FOLLOW_TIMEOUT = "24 hours";

const STEP_RETRY = { retries: { limit: 2, delay: "1 second" as const, backoff: "linear" as const } };

export const followUpParams = z.object({
  envelope: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) }),
  ref: z.string().min(1),
  kind: z.enum(["approval", "remainder"]),
});
export type FollowUpParams = z.infer<typeof followUpParams>;

export type FollowUpOutcome =
  | { kind: "closed"; ref: string }
  | { kind: "reminded"; ref: string; message: string }
  | { kind: "stopped"; reason: string };

/** An id the server can rebuild from the verified company and the order reference. */
export function followUpId(orgId: string, ref: string, kind: FollowUpParams["kind"]): string {
  return `follow-${kind}-${ref}-${orgId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
}

/**
 * The starter's rights NOW. A manager who was demoted, or anyone removed,
 * has lost the right, so the caller must not write.
 */
export async function followUpAuthority(db: D1Database, envelope: TenantEnvelope): Promise<{ ok: true; tenant: TenantContext } | { ok: false; reason: string }> {
  const checked = await checkEnvelope(db, envelope);
  if (!checked.ok) return { ok: false, reason: `Stopped: the person who started this is no longer a member of the company (${checked.reason}). Nothing was changed.` };
  if (checked.tenant.role !== "admin") return { ok: false, reason: "Stopped: the person who started this is no longer a manager. Nothing was changed." };
  return { ok: true, tenant: checked.tenant };
}

async function writeFollowUp(open: (ctx: Pick<TenantContext, "tier" | "databaseBinding">) => TenantDb, tenant: TenantContext): Promise<void> {
  // audit_log.tool allows only letters and underscores, so the order ref is not stored here. It is on the workflow output.
  await open(tenant).forTenant(tenant, (tx) => recordAudit(tx, tenant, "order_follow_up", "ok"));
}

export async function runOrderFollowUp(
  deps: { db: D1Database; databaseFor: (ctx: Pick<TenantContext, "tier" | "databaseBinding">) => TenantDb },
  payload: unknown,
  step: WorkflowStep,
): Promise<FollowUpOutcome> {
  const parsed = followUpParams.safeParse(payload);
  if (!parsed.success) return { kind: "stopped", reason: "The run's parameters were not valid." };
  const { envelope, ref, kind } = parsed.data;

  const start = await step.do("check the starter", STEP_RETRY, () => followUpAuthority(deps.db, envelope));
  if (!start.ok) return { kind: "stopped", reason: start.reason };

  try {
    await step.waitForEvent("wait for the shop", { type: FOLLOW_EVENT, timeout: FOLLOW_TIMEOUT });
  } catch {
    const reminded = await step.do("remind", STEP_RETRY, () => followUpAuthority(deps.db, envelope));
    if (!reminded.ok) return { kind: "stopped", reason: reminded.reason };
    await step.do("record the reminder", STEP_RETRY, () => writeFollowUp(deps.databaseFor, reminded.tenant));
    const message =
      kind === "approval"
        ? `Reminder: ${ref} is still waiting for a different manager to approve it.`
        : `Reminder: ${ref} still has goods outstanding. Record what arrived with receive_delivery.`;
    return { kind: "reminded", ref, message };
  }

  const again = await step.do("check before closing", STEP_RETRY, () => followUpAuthority(deps.db, envelope));
  if (!again.ok) return { kind: "stopped", reason: again.reason };
  await step.do("record the close", STEP_RETRY, () => writeFollowUp(deps.databaseFor, again.tenant));
  return { kind: "closed", ref };
}
