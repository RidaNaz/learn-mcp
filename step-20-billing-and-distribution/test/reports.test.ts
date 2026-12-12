/**
 * Step 13: year-end sales reports with Cloudflare Workflows.
 *
 *  - the months a report covers and the year's summary (pure functions);
 *  - the whole path through MCP, on the local Workflows engine: start a report,
 *    check it until it waits for approval, approve it, see it published, with
 *    totals checked against SQL written separately here;
 *  - who may start, see and approve a report;
 *  - authority at run time: the approver demoted (or the starter removed)
 *    between the approval and the publish step, and nothing is published;
 *  - durability: a failing step is retried and the run still finishes with
 *    the same report; a step that never recovers ends the report as failed,
 *    naming the step; nobody approving in time ends it as expired;
 *  - every write the steps make is safe to repeat.
 */
import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, describe, expect, it } from "vitest";
import { TOP_N, finishReport, publishReport, reportMonths, saveReport, summarizeYear, type MonthTotals, type ReportSummary } from "../src/reports";
import { APPROVAL_EVENT, type ReportParams } from "../src/report-workflow";
import { databaseFor } from "../src/router";
import { signUp, signedInClient, connect, getAccessToken, type TestUser } from "./helpers";
import { dropCompany, owner, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
type View = { report_id: string; state: string; current_step: string; reason: string | null; started_by_you: boolean; summary: ReportSummary | null };
const views = (r: ToolResult) => (r.structuredContent as { reports: View[] }).reports;

const AS_OF = "2026-11-30";

const companies: string[] = [];
async function company(name: string): Promise<{ client: Client; user: TestUser; orgId: string }> {
  const s = await signedInClient(name);
  companies.push(s.orgId);
  await seedCompany(s.orgId);
  return { client: s.client, user: s.user, orgId: s.orgId };
}
afterAll(() => Promise.all(companies.map((id) => dropCompany(id))));

async function startYearReport(client: Client, year: number): Promise<ToolResult> {
  const args = { year };
  const first = await client.callTool({ name: "start_sales_report", arguments: args });
  const confirmationToken = (first.structuredContent as { confirmation_token?: string } | undefined)?.confirmation_token;
  if (!confirmationToken) return first;
  return client.callTool({ name: "start_sales_report", arguments: { ...args, confirmation_token: confirmationToken } });
}

/** Adds a second person to a company in D1, as admin or member, and signs them in. */
async function addPerson(orgId: string, name: string, role: "admin" | "member"): Promise<{ client: Client; user: TestUser }> {
  const user = await signUp(name);
  await env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), orgId, user.userId, role, Date.now()).run();
  return { user, client: await connect(await getAccessToken(user, { orgId }), undefined, { modern: true }) };
}

/** The report row, read with the owner role (not through the tools). */
const rowOf = async (orgId: string, reportId: string) =>
  (await owner().query(`SELECT status, current_step, status_reason, summary, approved_by, published_at FROM public.sales_reports WHERE org_id = $1 AND report_id = $2`, [orgId, reportId]))[0] as
    { status: string; current_step: string; status_reason: string | null; summary: ReportSummary | null; approved_by: string | null; published_at: string | null };

/** A report recorded as start_sales_report would, so a test can start its run itself. */
async function recordedReport(orgId: string, userId: string, year = 2026): Promise<ReportParams> {
  const reportId = crypto.randomUUID();
  await owner().query(`INSERT INTO public.sales_reports (org_id, report_id, started_by, year, as_of) VALUES ($1, $2, $3, $4, $5)`, [orgId, reportId, userId, year, AS_OF]);
  return { envelope: { orgId, userId, requestId: "test" }, reportId, year, asOf: AS_OF, planAtStart: "free" };
}

/** Calls get_report_status until the report leaves `from` (or 60 s pass). */
async function waitWhile(client: Client, reportId: string, from: string): Promise<View> {
  let view: View | undefined;
  for (let i = 0; i < 120; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 500));
    const r = await client.callTool({ name: "get_report_status", arguments: { report_id: reportId } });
    expect(r.isError, text(r)).toBeFalsy();
    view = views(r)[0]!;
    if (view.state !== from) return view;
  }
  throw new Error(`Report ${reportId} stayed ${from}: ${JSON.stringify(view)}`);
}

/** The year's totals, computed here with plain SQL, separately from the Workflow's steps. */
async function expectedTotals(orgId: string, year: number) {
  const [row] = await owner().query(
    `SELECT count(DISTINCT o.order_id)::int AS orders, sum(oi.quantity * oi.unit_price)::float8 AS revenue
       FROM public.orders o JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.ordered_at BETWEEN make_date($2, 1, 1) AND LEAST(make_date($2, 12, 31), $3::date)`,
    [orgId, year, AS_OF],
  );
  return { orders: row!.orders as number, revenue: Number(row!.revenue ?? 0) };
}

describe("the months a report covers, and the year's summary", () => {
  it("a past year has 12 months, the year in progress the months so far, a future year none; December rolls over", () => {
    expect(reportMonths(2025, AS_OF).map((m) => m.month)).toEqual(Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}`));
    expect(reportMonths(2025, AS_OF).at(-1)).toEqual({ month: "2025-12", from: "2025-12-01", to: "2026-01-01" });
    expect(reportMonths(2026, AS_OF)).toHaveLength(11);
    expect(reportMonths(2027, AS_OF)).toEqual([]);
  });

  it("adds months up exactly (money in cents), merges products and customers by ID, and breaks ties by name", () => {
    const months: MonthTotals[] = [
      { month: "2026-01", products: [{ id: "1", name: "Tea", quantity: 3, orders: 2, cents: 10 }, { id: "2", name: "Sugar", quantity: 1, orders: 1, cents: 20 }], customers: [{ id: "9", name: "City Mart", orders: 2, cents: 30 }] },
      { month: "2026-02", products: [{ id: "1", name: "Tea", quantity: 1, orders: 1, cents: 10 }], customers: [{ id: "8", name: "Al-Noor", orders: 1, cents: 10 }] },
    ];
    const s = summarizeYear(2026, AS_OF, months);
    expect(s).toMatchObject({ orders: 3, revenue: 0.4, products_sold: 2, customers_buying: 2 });
    expect(s.by_month).toEqual([{ month: "2026-01", orders: 2, revenue: 0.3 }, { month: "2026-02", orders: 1, revenue: 0.1 }]);
    // Tea and Sugar both earned 20 cents: Sugar comes first by name.
    expect(s.top_products.map((p) => [p.name, p.quantity, p.revenue])).toEqual([["Sugar", 1, 0.2], ["Tea", 4, 0.2]]);
    expect(s.top_customers.map((c) => c.name)).toEqual(["City Mart", "Al-Noor"]);
    // 0.1 + 0.2 in floating point is 0.30000000000000004; in cents it is exact.
    expect(summarizeYear(2026, AS_OF, [{ month: "2026-01", products: [{ id: "1", name: "a", quantity: 1, orders: 1, cents: 10 }, { id: "2", name: "b", quantity: 1, orders: 1, cents: 20 }], customers: [] }]).revenue).toBe(0.3);
  });

  it(`lists at most ${TOP_N} products and customers, and the same months always give the same summary`, () => {
    const products = Array.from({ length: 15 }, (_, i) => ({ id: String(i), name: `P${i}`, quantity: 1, orders: 1, cents: 100 + i }));
    const months: MonthTotals[] = [{ month: "2026-01", products, customers: [] }];
    const s = summarizeYear(2026, AS_OF, months);
    expect(s.top_products).toHaveLength(TOP_N);
    expect(s.top_products[0]!.name).toBe("P14");
    expect(summarizeYear(2026, AS_OF, structuredClone(months))).toEqual(s);
  });
});

describe("through MCP, on the Workflows engine", () => {
  it("start → building → awaiting approval → approve → published, with totals that match SQL written separately", { timeout: 120_000 }, async () => {
    const { client, orgId, user } = await company("Rehana");
    const started = await startYearReport(client, 2026);
    expect(started.isError, text(started)).toBeFalsy();
    const { report_id, state } = started.structuredContent as { report_id: string; state: string };
    expect(state).toBe("running");

    const ready = await waitWhile(client, report_id, "running");
    expect(ready.state, ready.reason ?? "").toBe("awaiting_approval");
    expect(ready.current_step).toBe("waiting for approval");
    const want = await expectedTotals(orgId, 2026);
    expect(want.orders).toBeGreaterThan(0);
    expect(ready.summary).toMatchObject({ year: 2026, orders: want.orders, currency: "PKR" });
    expect(ready.summary!.revenue).toBeCloseTo(want.revenue, 2);
    expect(ready.summary!.by_month.map((m) => m.month)).toEqual(reportMonths(2026, new Date().toISOString().slice(0, 10)).map((m) => m.month));

    const approved = await client.callTool({ name: "approve_report", arguments: { report_id } });
    expect(approved.isError, text(approved)).toBeFalsy();
    const done = await waitWhile(client, report_id, "awaiting_approval");
    expect(done.state, done.reason ?? "").toBe("published");
    expect(await rowOf(orgId, report_id)).toMatchObject({ status: "published", approved_by: user.userId });

    // Approving again changes nothing: it is no longer waiting.
    const again = await client.callTool({ name: "approve_report", arguments: { report_id } });
    expect(again.isError).toBe(true);
    expect(text(again)).toContain("not waiting for approval");
  });

  it("cancels a paid-plan report if the company downgrades before approval", { timeout: 120_000 }, async () => {
    const { client, orgId } = await company("Ruqayya");
    await owner().query(
      `INSERT INTO public.billing_accounts (org_id, plan_key) VALUES ($1, 'pro')
       ON CONFLICT (org_id) DO UPDATE SET plan_key = 'pro'`,
      [orgId],
    );
    const started = await startYearReport(client, 2026);
    expect(started.isError, text(started)).toBeFalsy();
    const { report_id } = started.structuredContent as { report_id: string };
    expect((await waitWhile(client, report_id, "running")).state).toBe("awaiting_approval");

    await owner().query(`UPDATE public.billing_accounts SET plan_key = 'free' WHERE org_id = $1`, [orgId]);
    const approved = await client.callTool({ name: "approve_report", arguments: { report_id } });
    expect(approved.isError, text(approved)).toBeFalsy();
    const stopped = await waitWhile(client, report_id, "awaiting_approval");
    expect(stopped.state).toBe("cancelled");
    expect(stopped.reason).toMatch(/plan changed from pro to free/);
    expect(await rowOf(orgId, report_id)).toMatchObject({ status: "cancelled", approved_by: null, published_at: null });
  });

  it("refuses a year that hasn't started, and a report that is still being built can't be approved yet", async () => {
    const { client, orgId, user } = await company("Sadia");
    const future = await client.callTool({ name: "start_sales_report", arguments: { year: new Date().getUTCFullYear() + 1 } });
    expect(future.isError).toBe(true);
    expect(text(future)).toContain("hasn't started yet");
    const params = await recordedReport(orgId, user.userId);
    const early = await client.callTool({ name: "approve_report", arguments: { report_id: params.reportId } });
    expect(early.isError).toBe(true);
    expect(text(early)).toContain("still being built");
  });

  it("a member may start a report and see their own, but not approve; the admin sees every report in the company", { timeout: 60_000 }, async () => {
    const { client: adminClient, orgId } = await company("Tahira");
    const member = await addPerson(orgId, "Uzma", "member");
    const started = await startYearReport(member.client, 2025);
    expect(started.isError, text(started)).toBeFalsy();
    const { report_id } = started.structuredContent as { report_id: string };

    const mine = await member.client.callTool({ name: "get_report_status", arguments: { report_id } });
    expect(views(mine)[0]!.started_by_you).toBe(true);
    const asAdmin = await adminClient.callTool({ name: "get_report_status", arguments: {} });
    expect(views(asAdmin).map((v) => [v.report_id, v.started_by_you])).toContainEqual([report_id, false]);

    const refused = await member.client.callTool({ name: "approve_report", arguments: { report_id } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("only company admins can approve sales reports");

    // The admin's own report is not shown to the member.
    const adminReport = await startYearReport(adminClient, 2025);
    const adminId = (adminReport.structuredContent as { report_id: string }).report_id;
    const hidden = await member.client.callTool({ name: "get_report_status", arguments: { report_id: adminId } });
    expect(hidden.isError).toBe(true);
  });

  it("at most 3 of a user's reports build at once", async () => {
    const { client, orgId, user } = await company("Warda");
    for (let i = 0; i < 3; i++) await recordedReport(orgId, user.userId); // recorded as running
    const fourth = await startYearReport(client, 2026);
    expect(fourth.isError).toBe(true);
    expect(text(fourth)).toContain("already have 3 reports being built");
  });
});

describe("authority at run time: the publish step re-checks in D1", () => {
  it("the approver is demoted after approving and before publishing: the report is refused, not published", { timeout: 60_000 }, async () => {
    const { orgId, user: starter } = await company("Yasmin");
    const approver = await addPerson(orgId, "Zara", "admin");
    const params = await recordedReport(orgId, starter.userId);

    // The approval Zara sent while she was an admin (approve_report checked it)…
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId: approver.user.userId, requestId: "approved-while-admin" } });
    });
    // …then she is demoted before the publish step runs.
    await env.DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`).bind(approver.user.userId, orgId).run();
    await env.SALES_REPORT.create({ id: params.reportId, params });

    await run.waitForStatus("complete");
    expect(await run.getOutput()).toMatchObject({ kind: "refused" });
    const row = await rowOf(orgId, params.reportId);
    expect(row).toMatchObject({ status: "refused", current_step: "publish", approved_by: null, published_at: null });
    expect(row.status_reason).toContain("no longer a company admin");
  });

  it("the starter is removed from the company before publishing: refused, with the reason", { timeout: 60_000 }, async () => {
    const { orgId, user: approver } = await company("Abida");
    const starter = await addPerson(orgId, "Bushra", "member");
    const params = await recordedReport(orgId, starter.user.userId);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId: approver.userId, requestId: "t" } });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    // Removed once the report is saved and waiting, before the publish step.
    await run.waitForStepResult({ name: "save the report" });
    await env.DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`).bind(starter.user.userId, orgId).run();
    await run.waitForStatus("complete");
    const row = await rowOf(orgId, params.reportId);
    // Either check catches it: at the start (if the removal won the race) or right before publishing.
    expect(row.status).toBe("refused");
    expect(row.published_at).toBeNull();
    expect(row.status_reason).toContain("no longer a member");
  });

  it("with both rights intact, the same mocked approval publishes", { timeout: 60_000 }, async () => {
    const { orgId, user } = await company("Dua");
    const params = await recordedReport(orgId, user.userId, 2025);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId: user.userId, requestId: "t" } });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ kind: "published", approvedBy: user.userId });
    const row = await rowOf(orgId, params.reportId);
    expect(row.status).toBe("published");
    expect(row.summary!.by_month).toHaveLength(12);
    const want = await expectedTotals(orgId, 2025);
    expect(row.summary!.orders).toBe(want.orders);
  });
});

describe("durability: retries, failures and timeouts", () => {
  // Two full 12-month Workflow runs: ~40 s locally, over 60 s from GitHub's eastus2 runner to Neon in Singapore (7 Dec CI).
  it("a step that fails twice is retried and the run finishes with the same report as a clean run", { timeout: 180_000 }, async () => {
    const { orgId, user } = await company("Fiza");
    const clean = await recordedReport(orgId, user.userId);
    await using cleanRun = await introspectWorkflowInstance(env.SALES_REPORT, clean.reportId);
    await env.SALES_REPORT.create({ id: clean.reportId, params: clean });
    await cleanRun.waitForStepResult({ name: "save the report" });

    const flaky = await recordedReport(orgId, user.userId);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, flaky.reportId);
    await run.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read 2026-03" }, new Error("Neon timeout"), 2);
    });
    await env.SALES_REPORT.create({ id: flaky.reportId, params: flaky });
    await run.waitForStepResult({ name: "save the report" });

    const a = await rowOf(orgId, clean.reportId);
    const b = await rowOf(orgId, flaky.reportId);
    expect(b.status).toBe("awaiting_approval");
    expect(b.summary).toEqual(a.summary);
  });

  it("a step that never recovers ends the report as failed, naming the step and what to do next", { timeout: 60_000 }, async () => {
    const { client, orgId, user } = await company("Ghazala");
    const params = await recordedReport(orgId, user.userId);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read 2026-05" }, new Error("Neon timeout"));
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toMatchObject({ kind: "failed", step: "read 2026-05" });

    const r = await client.callTool({ name: "get_report_status", arguments: { report_id: params.reportId } });
    const view = views(r)[0]!;
    expect(view.state).toBe("failed");
    expect(view.current_step).toBe("read 2026-05");
    expect(view.reason).toContain('Failed at "read 2026-05"');
    expect(text(r)).toContain("Start a new report");
    // No internals: not the raw error, not a stack trace.
    expect(JSON.stringify(r)).not.toContain("Neon timeout");
  });

  it("nobody approving in time ends the report as expired", { timeout: 60_000 }, async () => {
    const { orgId, user } = await company("Hira");
    const params = await recordedReport(orgId, user.userId);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.forceEventTimeout({ name: "wait for approval" });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ kind: "expired" });
    const row = await rowOf(orgId, params.reportId);
    expect(row.status).toBe("expired");
    expect(row.summary).not.toBeNull(); // the report was built; it just wasn't approved
  });
});

describe("every write a step makes is safe to repeat", () => {
  it("saving twice writes the same report; publishing twice publishes once; an ended report can't be ended again", async () => {
    const { orgId, user } = await company("Iqra");
    const params = await recordedReport(orgId, user.userId);
    const db = databaseFor(env, { tier: "shared", databaseBinding: "HYPERDRIVE" });
    const summary = summarizeYear(2026, AS_OF, []);
    const tenant = { orgId, requestId: "t" };

    await db.forTenant(tenant, (tx) => saveReport(tx, orgId, params.reportId, summary));
    const first = await rowOf(orgId, params.reportId);
    await db.forTenant(tenant, (tx) => saveReport(tx, orgId, params.reportId, { ...summary, orders: 999 })); // a retry can't overwrite it
    expect(await rowOf(orgId, params.reportId)).toEqual(first);

    expect(await db.forTenant(tenant, (tx) => publishReport(tx, orgId, params.reportId, user.userId))).toBe(true);
    expect(await db.forTenant(tenant, (tx) => publishReport(tx, orgId, params.reportId, user.userId))).toBe(false);
    await db.forTenant(tenant, (tx) => finishReport(tx, orgId, params.reportId, "failed", "late failure", "publish"));
    expect((await rowOf(orgId, params.reportId)).status).toBe("published");
  });
});
