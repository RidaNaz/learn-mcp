/**
 * The generate_sales_report Workflow (step 13; periods, confirmation and
 * cancellation from step 14): one durable job per report, and the engine
 * behind each MCP task (tasks.ts).
 * The class itself is in index.ts (the one file that may use the tenant
 * router); it hands every run to runSalesReport() below.
 *
 * Durable execution: each `step.do` result is saved by Cloudflare. If the
 * Worker crashes or is redeployed, the run resumes after the last finished
 * step and never redoes it; a failing step is retried with its own policy.
 * Code OUTSIDE steps can run again on every resume, so it only decides what
 * to do next and never touches data.
 *
 * Steps, in order:
 *   1. "check the starter"         the user who started it is still a member
 *   1a. Only for a report longer than CONFIRM_ABOVE_MONTHS (step 14):
 *       "count the orders"         the period's size; status awaiting_confirmation
 *                                  (the task's input_required)
 *       "wait for confirmation"    step.waitForEvent, up to CONFIRM_TIMEOUT
 *       "check the confirmation"   the answer is the starter's, and the starter
 *                                  is STILL a member (else cancelled); a "no"
 *                                  cancels it too
 *   2. "read 2026-01" ... "-12"    one month's totals per step (pages)
 *   3. "add up the year"           the summary, a pure calculation
 *   4. "save the report"           status awaiting_approval
 *   5. "wait for approval"         step.waitForEvent, up to APPROVAL_TIMEOUT
 *   6. "publish"                   re-check approver (admin) and starter
 *                                  (member) in D1, then publish or refuse
 * If a step still fails after its retries, "record the failure" ends the
 * report as failed with the step's name and what to do next.
 *
 * Every step works inside forTenant() for the envelope's company, so
 * row-level security applies; the company comes only from the envelope that
 * start_sales_report built from the verified token.
 */
import { z } from "zod";
import type { WorkflowStep } from "cloudflare:workers";
import type { SalesDb, Tx } from "./db";
import { checkEnvelope, checkMembership, companyDatabase, type TenantContext, type TenantEnvelope } from "./tenant";
import { planCovers, planForCompanyDuringWork, type PlanKey } from "./billing";
import {
  CONFIRM_ABOVE_MONTHS,
  askConfirmation,
  countOrders,
  finishReport,
  markConfirmed,
  monthTotals,
  monthsBetween,
  periodMonths,
  publishReport,
  reportMonths,
  saveReport,
  setReportStep,
  summarizePeriod,
  summarizeYear,
  type MonthTotals,
} from "./reports";
import { errorSummary, logEvent } from "./log";

/** What the Workflow needs, handed in by index.ts (as for the queue consumers). */
export interface ReportDeps {
  /** The auth database (D1): memberships and roles, checked at run time. */
  db: D1Database;
  /** The tenant router: this company's business database. */
  databaseFor: (company: Pick<TenantContext, "tier" | "databaseBinding">) => SalesDb;
}

/** The event approve_report sends, and how long a report waits for it. */
export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_TIMEOUT = "7 days";
/** Who may approve a report. */
export const APPROVER_ROLE = "admin";

/** Step 14: the event tasks/update sends with the starter's answer, and how long a long report waits for it. */
export const CONFIRM_EVENT = "report-confirmation";
export const CONFIRM_TIMEOUT = "1 day";

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** A run's params: the tenant envelope from the verified request, and the report. */
export const reportParams = z.object({
  envelope: z.object({ orgId: z.string().min(1).max(64), userId: z.string().min(1).max(64), requestId: z.string().min(1).max(100) }),
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  planAtStart: z.enum(["free", "pro", "team"]),
  // Step 14: a run of months ("YYYY-MM"). Without them, the calendar `year`.
  from: month.optional(),
  to: month.optional(),
});
export type ReportParams = z.infer<typeof reportParams>;

/** The approval event's payload: who approved, from which request. */
export const approvalPayload = z.object({ approverId: z.string().min(1).max(64), requestId: z.string().min(1).max(100) });
export type ApprovalPayload = z.infer<typeof approvalPayload>;

/** The confirmation event's payload (step 14): who answered, from which request, and the answer. */
export const confirmationPayload = z.object({ userId: z.string().min(1).max(64), requestId: z.string().min(1).max(100), confirmed: z.boolean() });
export type ConfirmationPayload = z.infer<typeof confirmationPayload>;

/** How every database step retries: 3 more tries, 5 s then 10 s then 20 s, each try at most a minute. */
export const STEP_RETRY = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

export type ReportOutcome =
  | { kind: "published"; approvedBy: string }
  | { kind: "refused"; reason: string }
  | { kind: "expired" }
  | { kind: "cancelled"; reason: string }
  | { kind: "failed"; step: string; reason: string };

/** Thrown when the envelope's company has no database set up: the step's retries can't fix that. */
class CompanyGone extends Error {}

type CompanyDb = Pick<TenantContext, "tier" | "databaseBinding">;

/**
 * Runs `work` in one transaction for the envelope's company, on its own
 * database. `known` is the database the first step found (saved as that
 * step's result), so later steps don't ask D1 again: the free plan allows a
 * Workflow invocation only 50 subrequests. Without it (a refusal or failure
 * before the first step finished), the company is looked up.
 */
async function inCompany<T>(deps: ReportDeps, envelope: TenantEnvelope, known: CompanyDb | null, work: (tx: Tx) => Promise<T>): Promise<T> {
  const company = known ?? (await companyDatabase(deps.db, envelope.orgId));
  if (!company) throw new CompanyGone("This company is not set up any more.");
  return deps.databaseFor(company).forTenant(envelope, work);
}

class PlanDowngraded extends Error {
  constructor(readonly current: PlanKey, readonly required: PlanKey) {
    super(`Cancelled: the company's plan changed from ${required} to ${current} while this report was running.`);
  }
}

type PlanGuarded<T> = { allowed: true; value: T } | { allowed: false; current: PlanKey; required: PlanKey };

async function inCompanyAtPlan<T>(
  deps: ReportDeps,
  envelope: TenantEnvelope,
  known: CompanyDb | null,
  required: PlanKey,
  work: (tx: Tx) => Promise<T>,
): Promise<PlanGuarded<T>> {
  return inCompany(deps, envelope, known, async (tx) => {
    const current = await planForCompanyDuringWork(tx, envelope.orgId);
    if (!planCovers(current, required)) return { allowed: false, current, required };
    return { allowed: true, value: await work(tx) };
  });
}

function requireCurrentPlan<T>(result: PlanGuarded<T>): T {
  if (!result.allowed) throw new PlanDowngraded(result.current, result.required);
  return result.value;
}

/** Who has lost the right to publish, if anyone. Read from D1 NOW, never from the params. */
export async function publishRefusal(deps: ReportDeps, envelope: TenantEnvelope, approval: ApprovalPayload): Promise<string | null> {
  const approver = await checkMembership(deps.db, approval.approverId, envelope.orgId, approval.requestId);
  if (!approver.ok) return `Not published: the person who approved it can no longer act for the company (${approver.reason}).`;
  if (approver.tenant.role !== APPROVER_ROLE) return "Not published: the person who approved it is no longer a company admin, and only admins may approve reports.";
  const starter = await checkEnvelope(deps.db, envelope);
  if (!starter.ok) return `Not published: the person who started it is no longer a member of the company (${starter.reason}).`;
  return null;
}

export async function runSalesReport(deps: ReportDeps, payload: unknown, step: WorkflowStep): Promise<ReportOutcome> {
  const parsed = reportParams.safeParse(payload);
  // Nothing to record it in without valid params; the run just ends.
  if (!parsed.success) return { kind: "failed", step: "start", reason: "The run's parameters were not valid." };
  const { envelope, reportId, year, asOf, from, to, planAtStart } = parsed.data;
  const period = from && to ? { from, to } : null;
  const log = (fields: Record<string, unknown>, level: "log" | "error" = "log") =>
    logEvent({ event: "sales_report", orgId: envelope.orgId, userId: envelope.userId, requestId: envelope.requestId, reportId, ...fields }, level);

  // Which step is running, for the failure record. Set outside the steps, but
  // it only names the step; it never touches data.
  let current = "check the starter";
  let company: CompanyDb | null = null;
  try {
    // 1. Authority at run time: is the starter still a member?
    // Its saved result also names the company's database, for every later step.
    const start = await step.do(current, STEP_RETRY, async () => {
      const checked = await checkEnvelope(deps.db, envelope);
      return checked.ok
        ? { refusal: null, company: { tier: checked.tenant.tier, databaseBinding: checked.tenant.databaseBinding } }
        : { refusal: `Stopped: the person who started this report is no longer a member of the company (${checked.reason}).`, company: null };
    });
    const { refusal } = start;
    company = start.company;
    if (refusal) {
      await step.do("record the refusal", STEP_RETRY, () => inCompany(deps, envelope, company, (tx) => finishReport(tx, envelope.orgId, reportId, "refused", refusal, "check the starter")));
      log({ outcome: "refused", step: current });
      return { kind: "refused", reason: refusal };
    }

    const ranges = period ? periodMonths(period.from, period.to, asOf) : reportMonths(year, asOf);

    // 1a. Step 14: a long report waits for the starter to confirm its size.
    if (period && monthsBetween(period.from, period.to) > CONFIRM_ABOVE_MONTHS) {
      current = "count the orders";
      const count = await step.do(current, STEP_RETRY, () =>
        inCompanyAtPlan(deps, envelope, company, planAtStart, async (tx) => {
          const orders = await countOrders(tx, envelope.orgId, ranges, asOf);
          await askConfirmation(tx, envelope.orgId, reportId, orders);
          return orders;
        }),
      );
      requireCurrentPlan(count);
      log({ outcome: "awaiting_confirmation" });

      // Hibernates until tasks/update (or confirm_sales_report) sends the answer.
      current = "wait for confirmation";
      let answer: ConfirmationPayload;
      try {
        const event = await step.waitForEvent<ConfirmationPayload>(current, { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT });
        const checked = confirmationPayload.safeParse(event.payload);
        if (!checked.success) throw new Error("The confirmation event was not valid.");
        answer = checked.data;
      } catch {
        const reason = `Expired: nobody confirmed the report's size within ${CONFIRM_TIMEOUT}. Start a new report to try again.`;
        await step.do("record the expiry", STEP_RETRY, () => inCompany(deps, envelope, company, (tx) => finishReport(tx, envelope.orgId, reportId, "expired", reason, "wait for confirmation")));
        log({ outcome: "expired", step: "wait for confirmation" });
        return { kind: "expired" };
      }

      // Authority at run time: the answer must be the starter's, and the
      // starter must STILL be a member now (read from D1, not the params).
      current = "check the confirmation";
      const guardedVerdict = await step.do(current, STEP_RETRY, async () => {
        let reason: string | null = null;
        if (answer.userId !== envelope.userId) reason = "Cancelled: the answer did not come from the person who started the report.";
        else {
          const still = await checkEnvelope(deps.db, { ...envelope, requestId: answer.requestId });
          if (!still.ok) reason = `Cancelled: the person who started this report was removed from the company while it waited for confirmation (${still.reason}).`;
          else if (!answer.confirmed) reason = "Cancelled: you chose not to run this report.";
        }
        return inCompanyAtPlan(deps, envelope, company, planAtStart, async (tx) => {
          if (reason) {
            await finishReport(tx, envelope.orgId, reportId, "cancelled", reason, "check the confirmation");
            return { go: false, reason };
          }
          await markConfirmed(tx, envelope.orgId, reportId);
          return { go: true, reason: null };
        });
      });
      const verdict = requireCurrentPlan(guardedVerdict);
      if (!verdict.go) {
        log({ outcome: "cancelled", step: current });
        return { kind: "cancelled", reason: verdict.reason ?? "Cancelled." };
      }
    }

    // 2. One step per month: each saves only that month's small totals, never raw rows.
    const months: MonthTotals[] = [];
    for (const range of ranges) {
      current = `read ${range.month}`;
      const name = current;
      const month = await step.do(name, STEP_RETRY, () =>
        inCompanyAtPlan(deps, envelope, company, planAtStart, async (tx) => {
          await setReportStep(tx, envelope.orgId, reportId, name);
          return monthTotals(tx, envelope.orgId, range, asOf);
        }),
      );
      months.push(requireCurrentPlan(month));
    }

    // 3. Pure: the same months always give the same summary.
    current = "add up the year";
    const summary = await step.do(current, STEP_RETRY, async () => (period ? summarizePeriod(period.from, period.to, asOf, months) : summarizeYear(year, asOf, months)));

    // 4. Saved once; a retry finds it already saved.
    current = "save the report";
    requireCurrentPlan(await step.do(current, STEP_RETRY, () => inCompanyAtPlan(deps, envelope, company, planAtStart, (tx) => saveReport(tx, envelope.orgId, reportId, summary))));
    log({ outcome: "awaiting_approval", orders: summary.orders });

    // 5. Hibernates (no CPU, no cost) until approve_report sends the event.
    current = "wait for approval";
    let approval: ApprovalPayload;
    try {
      const event = await step.waitForEvent<ApprovalPayload>(current, { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      const checked = approvalPayload.safeParse(event.payload);
      if (!checked.success) throw new Error("The approval event was not valid.");
      approval = checked.data;
    } catch {
      const reason = `Expired: nobody approved it within ${APPROVAL_TIMEOUT}. Start a new report to try again.`;
      await step.do("record the expiry", STEP_RETRY, () => inCompany(deps, envelope, company, (tx) => finishReport(tx, envelope.orgId, reportId, "expired", reason, "wait for approval")));
      log({ outcome: "expired" });
      return { kind: "expired" };
    }

    // 6. Right before publishing, the rights are checked again in D1: the
    //    approver must STILL be an admin and the starter STILL a member.
    current = "publish";
    const guardedResult = await step.do(current, STEP_RETRY, async () => {
      const refused = await publishRefusal(deps, envelope, approval);
      return inCompanyAtPlan(deps, envelope, company, planAtStart, async (tx) => {
        if (refused) {
          await finishReport(tx, envelope.orgId, reportId, "refused", refused, "publish");
          return { published: false, reason: refused };
        }
        await publishReport(tx, envelope.orgId, reportId, approval.approverId);
        return { published: true, reason: null };
      });
    });
    const result = requireCurrentPlan(guardedResult);
    if (!result.published) {
      log({ outcome: "refused", step: "publish" });
      return { kind: "refused", reason: result.reason ?? "Not published." };
    }
    log({ outcome: "published", approvedBy: approval.approverId });
    return { kind: "published", approvedBy: approval.approverId };
  } catch (error) {
    if (error instanceof PlanDowngraded) {
      const reason = error.message;
      try {
        await step.do("record plan cancellation", STEP_RETRY, () =>
          inCompany(deps, envelope, company, (tx) => finishReport(tx, envelope.orgId, reportId, "cancelled", reason, current)),
        );
      } catch (recordError) {
        log({ outcome: "cancellation_record_failed", message: errorSummary(recordError) }, "error");
      }
      log({ outcome: "cancelled", reason });
      return { kind: "cancelled", reason };
    }
    // A step failed after all its retries (or the company is gone).
    const detail = errorSummary(error);
    log({ outcome: "failed", step: current, message: detail }, "error");
    const reason =
      error instanceof CompanyGone
        ? `Failed at "${current}": this company is not set up any more.`
        : `Failed at "${current}" after several tries (the sales database didn't answer). Nothing was published. Start a new report to try again.`;
    const failedStep = current;
    try {
      await step.do("record the failure", STEP_RETRY, () => inCompany(deps, envelope, company, (tx) => finishReport(tx, envelope.orgId, reportId, "failed", reason, failedStep)));
    } catch {
      // Even recording failed: get_report_status reads the engine's own status instead.
    }
    return { kind: "failed", step: failedStep, reason };
  }
}
