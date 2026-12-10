/**
 * Step 14: sales reports as MCP tasks (io.modelcontextprotocol/tasks).
 *
 * The client SDK has no Tasks runtime yet, so these tests speak raw JSON-RPC
 * over Streamable HTTP, the way a 2026-07-28 client does: the standard
 * headers, and the `_meta` envelope that declares (or not) the extension.
 *
 *  - periods: the months a report covers and its summary (pure functions);
 *  - the extension is advertised, and only a client that declares it gets a task;
 *  - a task runs, shows real progress, and completes with the report;
 *  - a report longer than 12 months waits in input_required with a form;
 *    tasks/update with "yes" runs it, with "no" cancels it;
 *  - tasks/cancel terminates the Workflow run;
 *  - authority at run time: the starter removed while the task waits in
 *    input_required, and the task is cancelled instead of continuing;
 *  - ownership: another company's task, or another person's, is "not found";
 *  - the fallback for clients without Tasks (get_report_status, confirm_sales_report).
 */
import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, describe, expect, it } from "vitest";
import { monthsBetween, periodMonths, summarizePeriod } from "../src/reports";
import { CONFIRM_EVENT, type ReportParams } from "../src/report-workflow";
import { TASKS_EXTENSION_ID, confirmKey } from "../src/tasks";
import { RESOURCE, connect, getAccessToken, signUp, signedInClient, workerFetch, type TestUser } from "./helpers";
import { dropCompany, owner, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

// ── A raw 2026-07-28 client ──────────────────────────────────────────────────

interface Rpc {
  result?: Record<string, unknown> & { resultType?: string; taskId?: string; status?: string; statusMessage?: string; structuredContent?: Record<string, unknown> };
  error?: { code: number; message: string; data?: unknown };
}

let nextId = 1;
/** One JSON-RPC request to /mcp as a 2026-07-28 client; `tasks` says whether it declares the extension. */
async function rpc(token: string, method: string, params: Record<string, unknown>, tasks = true): Promise<Rpc> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  // The standard Mcp-Name header mirrors the tool name or the task ID.
  const name = method === "tools/call" ? params.name : params.taskId;
  if (typeof name === "string") headers["mcp-name"] = name;
  const body = {
    jsonrpc: "2.0",
    id: nextId++,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "step-20-raw-test", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": tasks ? { extensions: { [TASKS_EXTENSION_ID]: {} } } : {},
      },
    },
  };
  const res = await workerFetch(RESOURCE, { method: "POST", headers, body: JSON.stringify(body) });
  const raw = await res.text();
  // The answer is plain JSON or one server-sent event.
  const json = raw.trimStart().startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
  expect(json, `${method}: HTTP ${res.status} ${raw.slice(0, 300)}`).not.toBe("");
  return JSON.parse(json) as Rpc;
}

const getTask = (token: string, taskId: string) => rpc(token, "tasks/get", { taskId });

/** Polls tasks/get until the status leaves `from` (or 60 s pass). */
async function waitWhile(token: string, taskId: string, from: string): Promise<NonNullable<Rpc["result"]>> {
  let last: Rpc | undefined;
  for (let i = 0; i < 120; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 500));
    last = await getTask(token, taskId);
    expect(last.error, JSON.stringify(last.error)).toBeUndefined();
    if (last.result!.status !== from) return last.result!;
  }
  throw new Error(`Task ${taskId} stayed ${from}: ${JSON.stringify(last)}`);
}

// ── Companies and people ─────────────────────────────────────────────────────

const companies: string[] = [];
async function company(name: string): Promise<{ client: Client; user: TestUser; orgId: string; token: string }> {
  const s = await signedInClient(name);
  companies.push(s.orgId);
  await seedCompany(s.orgId);
  return { client: s.client, user: s.user, orgId: s.orgId, token: s.token };
}
afterAll(() => Promise.all(companies.map((id) => dropCompany(id))));

async function addPerson(orgId: string, name: string, role: "admin" | "member"): Promise<{ user: TestUser; token: string }> {
  const user = await signUp(name);
  await env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), orgId, user.userId, role, Date.now()).run();
  return { user, token: await getAccessToken(user, { orgId }) };
}

const rowOf = async (orgId: string, reportId: string) =>
  (await owner().query(`SELECT status, current_step, status_reason, order_count, summary FROM public.sales_reports WHERE org_id = $1 AND report_id = $2`, [orgId, reportId]))[0] as
    { status: string; current_step: string; status_reason: string | null; order_count: number | null; summary: { orders: number; from?: string; to?: string; by_month: unknown[] } | null };

/** Orders in a period up to today, counted here with plain SQL, separately from the Workflow. */
async function ordersIn(orgId: string, from: string, to: string): Promise<number> {
  const [row] = await owner().query(
    `SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1 AND ordered_at >= $2::date AND ordered_at < ($3::date + interval '1 month') AND ordered_at <= current_date`,
    [orgId, `${from}-01`, `${to}-01`],
  );
  return row!.n as number;
}

async function generate(token: string, from: string, to: string, tasks = true): Promise<Rpc> {
  const args = { from, to };
  const first = await rpc(token, "tools/call", { name: "generate_sales_report", arguments: args }, tasks);
  const confirmationToken = first.result?.structuredContent?.confirmation_token;
  if (typeof confirmationToken !== "string") return first;

  // These integration tests model the user agreeing to the monthly usage prompt.
  return rpc(token, "tools/call", {
    name: "generate_sales_report",
    arguments: { ...args, confirmation_token: confirmationToken },
  }, tasks);
}

// Twelve months ending last month, and eighteen (which needs confirmation).
const monthOffset = (n: number) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const TWELVE = { from: monthOffset(-12), to: monthOffset(-1) };
const EIGHTEEN = { from: monthOffset(-18), to: monthOffset(-1) };

// ── Pure functions ───────────────────────────────────────────────────────────

describe("periods: the months a report covers", () => {
  it("crosses a year boundary, stops at as_of's month, and counts months both ends included", () => {
    expect(periodMonths("2025-11", "2026-02", "2026-11-30").map((m) => m.month)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(periodMonths("2025-12", "2025-12", "2026-11-30")).toEqual([{ month: "2025-12", from: "2025-12-01", to: "2026-01-01" }]);
    expect(periodMonths("2026-10", "2026-12", "2026-11-30").map((m) => m.month)).toEqual(["2026-10", "2026-11"]);
    expect(monthsBetween("2025-07", "2026-12")).toBe(18);
    expect(monthsBetween("2026-02", "2026-01")).toBe(0);
  });

  it("a period's summary is a year's summary plus the months it covers", () => {
    expect(summarizePeriod("2025-07", "2026-06", "2026-11-30", [])).toMatchObject({ year: 2026, from: "2025-07", to: "2026-06", orders: 0 });
  });
});

// ── The extension through MCP ────────────────────────────────────────────────

describe("the Tasks extension", () => {
  it("is advertised, and only a client that declares it gets a task; the others get the step 13 answer", { timeout: 60_000 }, async () => {
    const { token } = await company("Kiran");
    const discover = await rpc(token, "server/discover", {});
    expect((discover.result as { capabilities: { extensions: Record<string, unknown> } }).capabilities.extensions[TASKS_EXTENSION_ID]).toEqual({});

    const plain = await generate(token, TWELVE.from, TWELVE.to, false);
    expect(plain.result!.resultType).toBe("complete");
    expect((plain.result!.structuredContent as { report_id: string }).report_id).toMatch(/^[0-9a-f-]{36}$/);

    // tasks/* from a client that didn't declare the extension: the spec's -32021.
    const refused = await rpc(token, "tasks/get", { taskId: (plain.result!.structuredContent as { report_id: string }).report_id }, false);
    expect(refused.error).toMatchObject({ code: -32021, message: "Missing required client capability" });
  });

  it("a 12-month report runs as a task: working with real progress, then completed with the report, matching SQL", { timeout: 120_000 }, async () => {
    const { token, orgId } = await company("Lubna");
    const created = await generate(token, TWELVE.from, TWELVE.to);
    expect(created.error, JSON.stringify(created.error)).toBeUndefined();
    const task = created.result!;
    expect(task).toMatchObject({ resultType: "task", status: "working", ttlMs: expect.any(Number), pollIntervalMs: 5000 });
    expect(task.taskId).toMatch(/^[0-9a-f-]{36}$/);
    // Readable straight away: the task ID is the report ID and the Workflow instance ID.
    expect((await env.SALES_REPORT.get(task.taskId!)).id).toBe(task.taskId);

    const messages = new Set<string>();
    let done = (await getTask(token, task.taskId!)).result!;
    for (let i = 0; i < 120 && done.status === "working"; i++) {
      messages.add(done.statusMessage!);
      await new Promise((resolve) => setTimeout(resolve, 300));
      done = (await getTask(token, task.taskId!)).result!;
    }
    expect(done.status, JSON.stringify(done)).toBe("completed");
    expect(done.resultType).toBe("complete");
    const result = done.result as { content: Array<{ text: string }>; structuredContent: { reports: Array<{ summary: { orders: number; from: string; to: string } }> }; isError?: boolean };
    expect(result.isError).toBeUndefined();
    const summary = result.structuredContent.reports[0]!.summary;
    expect(summary).toMatchObject({ from: TWELVE.from, to: TWELVE.to, orders: await ordersIn(orgId, TWELVE.from, TWELVE.to) });
    expect(result.content[0]!.text).toContain("approve_report");
    // Progress came from the Workflow's steps ("Reading 2026-03 (n of 12 months)" or the step's name).
    expect([...messages].every((m) => /Reading \d{4}-\d{2} \(\d+ of 12 months\)|Building the report|Started/.test(m)), [...messages].join(" | ")).toBe(true);
  });

  it("an 18-month report waits in input_required with a form stating its size; yes runs it to the end", { timeout: 120_000 }, async () => {
    const { token, orgId } = await company("Mehwish");
    const { taskId } = (await generate(token, EIGHTEEN.from, EIGHTEEN.to)).result!;
    const waiting = await waitWhile(token, taskId!, "working");
    expect(waiting.status).toBe("input_required");
    const requests = waiting.inputRequests as Record<string, { method: string; params: { mode: string; message: string; requestedSchema: { properties: Record<string, unknown> } } }>;
    const form = requests[confirmKey(taskId!)]!;
    expect(form.method).toBe("elicitation/create");
    expect(form.params.mode).toBe("form");
    const orders = await ordersIn(orgId, EIGHTEEN.from, EIGHTEEN.to);
    expect(form.params.message).toContain(`covers 18 months (${EIGHTEEN.from} to ${EIGHTEEN.to}) and ${orders} orders`);
    expect(Object.keys(form.params.requestedSchema.properties)).toEqual(["confirm"]);

    const ack = await rpc(token, "tasks/update", { taskId, inputResponses: { [confirmKey(taskId!)]: { action: "accept", content: { confirm: true } } } });
    expect(ack.error, JSON.stringify(ack.error)).toBeUndefined();
    expect(ack.result).toMatchObject({ resultType: "complete" });

    let done = await waitWhile(token, taskId!, "input_required");
    if (done.status === "working") done = await waitWhile(token, taskId!, "working");
    expect(done.status, JSON.stringify(done)).toBe("completed");
    const row = await rowOf(orgId, taskId!);
    expect(row).toMatchObject({ status: "awaiting_approval", order_count: orders });
    expect(row.summary!.by_month).toHaveLength(18);
  });

  it("no to the size question cancels the task, and nothing is built", { timeout: 90_000 }, async () => {
    const { token, orgId } = await company("Nida");
    const { taskId } = (await generate(token, EIGHTEEN.from, EIGHTEEN.to)).result!;
    await waitWhile(token, taskId!, "working");
    await rpc(token, "tasks/update", { taskId, inputResponses: { [confirmKey(taskId!)]: { action: "decline" } } });
    const done = await waitWhile(token, taskId!, "input_required");
    expect(done).toMatchObject({ status: "cancelled", statusMessage: "Cancelled: you chose not to run this report." });
    expect((await rowOf(orgId, taskId!)).summary).toBeNull();
  });

  it("tasks/cancel ends the report AND terminates its Workflow run; a finished task can't be cancelled", { timeout: 90_000 }, async () => {
    const { token, orgId } = await company("Ourooj");
    const { taskId } = (await generate(token, EIGHTEEN.from, EIGHTEEN.to)).result!;
    await waitWhile(token, taskId!, "working"); // parked in input_required: a stable moment to cancel
    const cancelled = await rpc(token, "tasks/cancel", { taskId });
    expect(cancelled.error, JSON.stringify(cancelled.error)).toBeUndefined();

    expect((await getTask(token, taskId!)).result).toMatchObject({ status: "cancelled", statusMessage: "Cancelled by the person who started it." });
    expect(await (await env.SALES_REPORT.get(taskId!)).status()).toMatchObject({ status: "terminated" });
    expect(await rowOf(orgId, taskId!)).toMatchObject({ status: "cancelled", summary: null });

    const again = await rpc(token, "tasks/cancel", { taskId });
    expect(again.error).toMatchObject({ code: -32602 });
    expect(again.error!.message).toContain("already finished");
  });
});

describe("authority at run time: the starter removed while the task waits in input_required", () => {
  it("is cancelled with the reason when the answer arrives, instead of building the report", { timeout: 90_000 }, async () => {
    const { orgId } = await company("Parveen");
    const starter = await addPerson(orgId, "Qudsia", "member");
    const reportId = crypto.randomUUID();
    await owner().query(
      `INSERT INTO public.sales_reports (org_id, report_id, started_by, year, as_of, from_month, to_month) VALUES ($1, $2, $3, $4, current_date, $5::date, $6::date)`,
      [orgId, reportId, starter.user.userId, Number(EIGHTEEN.to.slice(0, 4)), `${EIGHTEEN.from}-01`, `${EIGHTEEN.to}-01`],
    );
    const params: ReportParams = { envelope: { orgId, userId: starter.user.userId, requestId: "t" }, reportId, year: Number(EIGHTEEN.to.slice(0, 4)), asOf: new Date().toISOString().slice(0, 10), planAtStart: "free", ...EIGHTEEN };
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
    await env.SALES_REPORT.create({ id: reportId, params });
    await run.waitForStepResult({ name: "count the orders" });
    expect((await rowOf(orgId, reportId)).status).toBe("awaiting_confirmation");

    // Removed while the task waits…
    await env.DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`).bind(starter.user.userId, orgId).run();
    // …so their own tasks/update is refused at the door (403), and even a "yes"
    // that was already on its way when they were removed builds nothing.
    const door = await workerFetch(RESOURCE, {
      method: "POST",
      headers: { authorization: `Bearer ${starter.token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tasks/update", "mcp-name": reportId },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tasks/update", params: { taskId: reportId, inputResponses: {} } }),
    });
    expect(door.status).toBe(403);
    await (await env.SALES_REPORT.get(reportId)).sendEvent({ type: CONFIRM_EVENT, payload: { userId: starter.user.userId, requestId: "sent-before-removal", confirmed: true } });

    await run.waitForStatus("complete");
    expect(await run.getOutput()).toMatchObject({ kind: "cancelled" });
    const row = await rowOf(orgId, reportId);
    expect(row).toMatchObject({ status: "cancelled", current_step: "check the confirmation", summary: null });
    expect(row.status_reason).toContain("removed from the company while it waited for confirmation");
  });
});

describe("ownership: a task ID outside what I may see is simply not found", () => {
  it("another company's task is refused by tasks/get, tasks/update and tasks/cancel exactly like a made-up ID, and keeps running", { timeout: 90_000 }, async () => {
    const theirs = await company("Rabia");
    const me = await company("Saima");
    const { taskId } = (await generate(theirs.token, EIGHTEEN.from, EIGHTEEN.to)).result!;
    await waitWhile(theirs.token, taskId!, "working");
    const madeUp = crypto.randomUUID();
    for (const [method, extra] of [["tasks/get", {}], ["tasks/update", { inputResponses: { [confirmKey(taskId!)]: { action: "accept", content: { confirm: true } } } }], ["tasks/cancel", {}]] as const) {
      const guessed = await rpc(me.token, method, { taskId, ...extra });
      const nowhere = await rpc(me.token, method, { taskId: madeUp, ...extra });
      expect(guessed.error, method).toEqual({ code: -32602, message: "Failed to retrieve task: Task not found" });
      expect(nowhere.error, method).toEqual(guessed.error);
      expect(JSON.stringify(guessed), method).not.toContain(theirs.orgId);
    }
    // My update and cancel reached nothing: it still waits for ITS starter.
    expect((await getTask(theirs.token, taskId!)).result!.status).toBe("input_required");
    expect((await rowOf(theirs.orgId, taskId!)).status).toBe("awaiting_confirmation");
    // Not a UUID at all: the same answer, and no database error.
    expect((await rpc(me.token, "tasks/get", { taskId: "not-a-task" })).error).toEqual({ code: -32602, message: "Failed to retrieve task: Task not found" });
  });

  it("in my company, a member can't see the admin's task; the admin sees the member's, but only the starter may answer it", { timeout: 90_000 }, async () => {
    const admin = await company("Tooba");
    const member = await addPerson(admin.orgId, "Umama", "member");
    const adminTask = (await generate(admin.token, TWELVE.from, TWELVE.to)).result!.taskId!;
    expect((await getTask(member.token, adminTask)).error).toEqual({ code: -32602, message: "Failed to retrieve task: Task not found" });

    const memberTask = (await generate(member.token, EIGHTEEN.from, EIGHTEEN.to)).result!.taskId!;
    await waitWhile(member.token, memberTask, "working");
    // The admin sees it waiting, without the form (the question is the starter's)…
    const seen = (await getTask(admin.token, memberTask)).result!;
    expect(seen).toMatchObject({ status: "working", statusMessage: "Waiting for the person who started it to confirm the report's size." });
    expect(seen.inputRequests).toBeUndefined();
    // …and can't answer it.
    const answer = await rpc(admin.token, "tasks/update", { taskId: memberTask, inputResponses: { [confirmKey(memberTask)]: { action: "accept", content: { confirm: true } } } });
    expect(answer.error).toMatchObject({ code: -32602 });
    expect((await rowOf(admin.orgId, memberTask)).status).toBe("awaiting_confirmation");
    // An admin may cancel it.
    expect((await rpc(admin.token, "tasks/cancel", { taskId: memberTask })).error).toBeUndefined();
    expect((await getTask(member.token, memberTask)).result).toMatchObject({ status: "cancelled", statusMessage: "Cancelled by a company admin." });
  });
});

describe("the fallback, for clients without Tasks", () => {
  it("generate_sales_report returns a report ID; get_report_status asks for confirmation; confirm_sales_report answers it (starter only)", { timeout: 120_000 }, async () => {
    const { client, orgId } = await company("Wajiha");
    const usageAsk = await client.callTool({ name: "generate_sales_report", arguments: EIGHTEEN });
    const confirmation_token = (usageAsk.structuredContent as { confirmation_token: string }).confirmation_token;
    expect(confirmation_token).toMatch(/^v1\./);
    const started = await client.callTool({ name: "generate_sales_report", arguments: { ...EIGHTEEN, confirmation_token } });
    expect(started.isError, text(started)).toBeFalsy();
    const { report_id, needs_confirmation } = started.structuredContent as { report_id: string; needs_confirmation: boolean };
    expect(needs_confirmation).toBe(true);

    let state = "";
    for (let i = 0; i < 120 && state !== "awaiting_confirmation"; i++) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 500));
      const r = await client.callTool({ name: "get_report_status", arguments: { report_id } });
      state = (r.structuredContent as { reports: Array<{ state: string }> }).reports[0]!.state;
      if (state === "awaiting_confirmation") expect(text(r)).toContain("confirm_sales_report");
    }
    expect(state).toBe("awaiting_confirmation");

    // Someone else in the company can't answer it…
    const other = await addPerson(orgId, "Yumna", "admin");
    const asOther = await connect(other.token, undefined, { modern: true });
    const refused = await asOther.callTool({ name: "confirm_sales_report", arguments: { report_id, confirm: true } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("Only the person who started a report can confirm it");

    // …the starter can.
    const answered = await client.callTool({ name: "confirm_sales_report", arguments: { report_id, confirm: false } });
    expect(answered.isError, text(answered)).toBeFalsy();
    for (let i = 0; i < 60 && (await rowOf(orgId, report_id)).status !== "cancelled"; i++) await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await rowOf(orgId, report_id)).status).toBe("cancelled");
  });

  it("checks its period: backwards, too long, in the future, before 2000", async () => {
    const { client } = await company("Zoya");
    const call = (from: string, to: string) => client.callTool({ name: "generate_sales_report", arguments: { from, to } });
    expect(text(await call("2026-05", "2026-01"))).toContain("backwards");
    expect(text(await call("2023-01", "2025-06"))).toContain("at most 24");
    expect(text(await call(monthOffset(-1), monthOffset(2)))).toContain("is in the future");
    expect(text(await call("1999-01", "1999-12"))).toContain("Reports start from 2000-01");
  });
});
