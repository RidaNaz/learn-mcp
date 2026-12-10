/**
 * The MCP Tasks extension (io.modelcontextprotocol/tasks, step 14): the
 * standard protocol face of the step 13 sales-report Workflow.
 *
 * - A client that declares the extension on a tools/call gets a task back
 *   from generate_sales_report straight away (resultType "task"). Its taskId
 *   IS the report ID, which is also the Workflow instance ID, so any copy of
 *   this stateless Worker can answer for it: nothing is kept in memory.
 * - tasks/get reads the report's row (this company only, row-level security)
 *   and the engine's status, and maps them to a task status.
 * - tasks/update carries the starter's answer to an input_required task (the
 *   size confirmation of a long report) to the Workflow's waitForEvent.
 * - tasks/cancel ends the report and terminates its Workflow run.
 *
 * Ownership: every method looks the task up in the CALLER's company and
 * checks the caller may see it (the starter, or a company admin). A task ID
 * from another company, or one this user may not see, gets exactly the same
 * error as an ID that doesn't exist. The spec has no tasks/list, so nobody
 * can list another person's tasks either.
 *
 * Clients without the extension keep using start_sales_report,
 * get_report_status and confirm_sales_report (the step 13 fallback).
 */
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";
/** How long a task can be read after it is created: as long as approve_report waits, plus a day. */
export const TASK_TTL_MS = 8 * 24 * 60 * 60 * 1000;
/** How often a client should poll tasks/get. */
export const TASK_POLL_MS = 5_000;
/** The spec's error code for a client that didn't declare the extension. */
export const MISSING_CAPABILITY = -32021;

/** The key of the size confirmation in inputRequests; unique per task, never reused. */
export const confirmKey = (taskId: string) => `confirm-size-${taskId}`;

/** Did this request declare the Tasks extension (`_meta` client capabilities, 2026-07-28)? */
export function clientSupportsTasks(ctx: unknown): boolean {
  const caps = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } } | undefined)?.mcpReq?.envelope?.["io.modelcontextprotocol/clientCapabilities"] as
    | { extensions?: Record<string, unknown> }
    | undefined;
  return caps?.extensions?.[TASKS_EXTENSION_ID] !== undefined;
}

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** A tool result, as the completed task's result. */
export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** One report as a task, worked out by server.ts from the report row and the engine. */
export type TaskState =
  | { status: "working"; message: string }
  | { status: "input_required"; message: string; form: { message: string; requestedSchema: Record<string, unknown> } }
  | { status: "completed"; message: string; result: ToolResult }
  | { status: "failed"; message: string }
  | { status: "cancelled"; message: string };

export interface TaskRecord {
  taskId: string;
  createdAt: string;
  lastUpdatedAt: string;
  state: TaskState;
}

/** What tasks.ts needs from server.ts, for this request's verified caller. */
export interface TaskBackend {
  /** The task if it is in the caller's company AND the caller may see it; otherwise null. */
  find(taskId: string): Promise<TaskRecord | null>;
  /** True when the caller started this task (only the starter answers its questions). */
  startedByCaller(taskId: string): Promise<boolean>;
  /** Sends the starter's answer to the waiting Workflow. */
  answer(taskId: string, confirmed: boolean): Promise<void>;
  /** Ends the report as cancelled and terminates its Workflow run. False if it had already ended. */
  cancel(taskId: string): Promise<boolean>;
}

/** The task fields every response carries (CreateTaskResult, tasks/get). */
export function taskFields(task: TaskRecord) {
  const { state } = task;
  return {
    taskId: task.taskId,
    status: state.status,
    statusMessage: state.message,
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_MS,
    ...(state.status === "input_required"
      ? { inputRequests: { [confirmKey(task.taskId)]: { method: "elicitation/create", params: { mode: "form", ...state.form } } } }
      : {}),
    ...(state.status === "completed" ? { result: state.result } : {}),
    // A failed task carries a JSON-RPC style error: the job itself broke.
    ...(state.status === "failed" ? { error: { code: ProtocolErrorCode.InternalError, message: state.message } } : {}),
  };
}

/** The immediate answer to a task-augmented tools/call: the task, created and readable with tasks/get. */
export function createTaskResult(task: TaskRecord) {
  return { resultType: "task" as const, ...taskFields(task) };
}

const notFound = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Failed to retrieve task: Task not found");

function requireCapability(ctx: unknown): void {
  if (!clientSupportsTasks(ctx)) {
    throw new ProtocolError(MISSING_CAPABILITY, "Missing required client capability", { requiredCapabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } } });
  }
}

const taskIdParam = z.string().min(1).max(100);
const getParams = z.object({ taskId: taskIdParam }).passthrough();
// inputResponses is a reserved field: the SDK lifts it off the params before
// the handler runs and hands it over as ctx.mcpReq.inputResponses.
const updateParams = z.object({ taskId: taskIdParam, inputResponses: z.record(z.string(), z.unknown()).optional() }).passthrough();

function responsesOf(params: { inputResponses?: Record<string, unknown> }, ctx: unknown): Record<string, unknown> {
  return params.inputResponses ?? (ctx as { mcpReq?: { inputResponses?: Record<string, unknown> } }).mcpReq?.inputResponses ?? {};
}
const cancelParams = z.object({ taskId: taskIdParam }).passthrough();

/** The answer to the size form: accept with confirm=true runs it; anything else (decline, cancel, false) doesn't. */
const formAnswer = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: z.object({ confirm: z.boolean().optional() }).passthrough().optional() }).passthrough();

/** Advertises the extension and registers tasks/get, tasks/update and tasks/cancel on this request's server. */
export function attachTasks(mcp: McpServer, backend: (ctx: unknown) => TaskBackend): void {
  const server = mcp.server;
  server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID]: {} } });

  server.setRequestHandler("tasks/get", { params: getParams }, async ({ taskId }, ctx) => {
    requireCapability(ctx);
    const task = await backend(ctx).find(taskId);
    if (!task) throw notFound();
    return taskFields(task);
  });

  server.setRequestHandler("tasks/update", { params: updateParams }, async (params, ctx) => {
    const { taskId } = params;
    const inputResponses = responsesOf(params, ctx);
    requireCapability(ctx);
    const tasks = backend(ctx);
    const task = await tasks.find(taskId);
    // Only the person who started the task may answer it; to anyone else it doesn't exist.
    if (!task || !(await tasks.startedByCaller(taskId))) throw notFound();
    const response = inputResponses[confirmKey(taskId)];
    // Responses to keys that aren't outstanding are ignored (the spec's SHOULD).
    if (task.state.status !== "input_required" || response === undefined) return {};
    const parsed = formAnswer.safeParse(response);
    if (!parsed.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Invalid response for ${confirmKey(taskId)}: expected an elicitation result with action accept, decline or cancel.`);
    await tasks.answer(taskId, parsed.data.action === "accept" && parsed.data.content?.confirm === true);
    return {};
  });

  server.setRequestHandler("tasks/cancel", { params: cancelParams }, async ({ taskId }, ctx) => {
    requireCapability(ctx);
    const tasks = backend(ctx);
    const task = await tasks.find(taskId);
    if (!task) throw notFound();
    if (task.state.status === "completed" || task.state.status === "failed" || task.state.status === "cancelled" || !(await tasks.cancel(taskId))) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Cannot cancel task: it has already finished (${task.state.status}).`);
    }
    return {};
  });
}
