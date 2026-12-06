/**
 * The generate_sales_report Workflow (step 13): one durable job per report.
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
import { finishReport, monthTotals, publishReport, reportMonths, saveReport, setReportStep, summarizeYear, type MonthTotals } from "./reports";
import { logEvent } from "./log";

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

/** A run's params: the tenant envelope from the verified request, and the report. */
export const reportParams = z.object({
  envelope: z.object({ orgId: z.string().min(1).max(64), userId: z.string().min(1).max(64), requestId: z.string().min(1).max(100) }),
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type ReportParams = z.infer<typeof reportParams>;

/** The approval event's payload: who approved, from which request. */
export const approvalPayload = z.object({ approverId: z.string().min(1).max(64), requestId: z.string().min(1).max(100) });
export type ApprovalPayload = z.infer<typeof approvalPayload>;

/** How every database step retries: 3 more tries, 5 s then 10 s then 20 s, each try at most a minute. */
export const STEP_RETRY = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

export type ReportOutcome =
  | { kind: "published"; approvedBy: string }
  | { kind: "refused"; reason: string }
  | { kind: "expired" }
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
  const { envelope, reportId, year, asOf } = parsed.data;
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

    // 2. One step per month: each saves only that month's small totals, never raw rows.
    const months: MonthTotals[] = [];
    for (const range of reportMonths(year, asOf)) {
      current = `read ${range.month}`;
      const name = current;
      months.push(
        await step.do(name, STEP_RETRY, () =>
          inCompany(deps, envelope, company, async (tx) => {
            await setReportStep(tx, envelope.orgId, reportId, name);
            return monthTotals(tx, envelope.orgId, range, asOf);
          }),
        ),
      );
    }

    // 3. Pure: the same months always give the same summary.
    current = "add up the year";
    const summary = await step.do(current, STEP_RETRY, async () => summarizeYear(year, asOf, months));

    // 4. Saved once; a retry finds it already saved.
    current = "save the report";
    await step.do(current, STEP_RETRY, () => inCompany(deps, envelope, company, (tx) => saveReport(tx, envelope.orgId, reportId, summary)));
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
    const result = await step.do(current, STEP_RETRY, async () => {
      const refused = await publishRefusal(deps, envelope, approval);
      return inCompany(deps, envelope, company, async (tx) => {
        if (refused) {
          await finishReport(tx, envelope.orgId, reportId, "refused", refused, "publish");
          return { published: false, reason: refused };
        }
        await publishReport(tx, envelope.orgId, reportId, approval.approverId);
        return { published: true, reason: null };
      });
    });
    if (!result.published) {
      log({ outcome: "refused", step: "publish" });
      return { kind: "refused", reason: result.reason ?? "Not published." };
    }
    log({ outcome: "published", approvedBy: approval.approverId });
    return { kind: "published", approvedBy: approval.approverId };
  } catch (error) {
    // A step failed after all its retries (or the company is gone).
    const detail = error instanceof Error ? error.message : String(error);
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
