import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  COMPARISONS,
  COMPARISON_NAMES,
  ER_DIAGRAM,
  QUESTIONS,
  QUESTION_NAMES,
  answerQuestion,
  compareDesigns,
  defaultPeriod,
  describeSchema,
  type TableInfo,
} from "./sales";
import type { SalesDb, Tx } from "./db";
import { OrderRejected, createOrder, getOrder, listOrders, type OrderDetail } from "./orders";
import type { CursorSealer } from "./cursor";
import { logEvent } from "./log";
import { CURRENCIES, SettingsRejected, getSettings, saveSettings, type CompanySettings } from "./settings";
import { MemberRejected, type MemberDirectory } from "./members";
import type { TenantContext } from "./tenant";

/** A recoverable error: the model reads the message and can try again. */
function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

/** A calendar date the model can type, checked to be a real day. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD, e.g. 2026-11-01")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "Not a real calendar date");

const MAX_PERIOD_DAYS = 3 * 366;
const rowsSchema = z.array(z.record(z.string(), z.unknown()));

/** A small Markdown table for the text part of a result (structuredContent has the full rows). */
function markdownTable(rows: Array<Record<string, unknown>>, max = 15): string {
  if (rows.length === 0) return "(no rows)";
  const cols = Object.keys(rows[0]!);
  const cell = (v: unknown) => (Array.isArray(v) ? v.join(", ") : String(v ?? "")).replaceAll("|", "/");
  const lines = [`| ${cols.join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`];
  for (const r of rows.slice(0, max)) lines.push(`| ${cols.map((c) => cell(r[c])).join(" | ")} |`);
  if (rows.length > max) lines.push(`… and ${rows.length - max} more row(s) in the structured result.`);
  return lines.join("\n");
}

/** Checks a period; returns why it's invalid, or null. */
function periodError(period: { from: string; to: string }): string | null {
  if (period.from > period.to) return `The period is backwards: 'from' (${period.from}) is after 'to' (${period.to}). Swap them and try again.`;
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000;
  if (days > MAX_PERIOD_DAYS) return `The period is ${Math.round(days)} days long; the maximum is 3 years. Ask for a shorter period.`;
  return null;
}

/** One answer for "no such order here", whatever the reason (book lesson 19.10). */
const notFound = (orderRef: string) => `No order ${orderRef} in your company. Check the reference, or use list_orders to find it.`;

function orderText(o: OrderDetail): string {
  return [
    `Order ${o.order_ref}, ${o.ordered_at}, for ${o.customer} (${o.city}):`,
    "",
    markdownTable(o.lines as unknown as Array<Record<string, unknown>>, 20),
    "",
    `Total: PKR ${o.total.toLocaleString("en-US")}`,
  ].join("\n");
}

function schemaMarkdown(tables: TableInfo[]): string {
  const parts = tables.map((t) =>
    [
      `### ${t.table} (${t.rowsInYourCompany} rows in your company)`,
      t.purpose,
      ...t.columns.map((c) => `- \`${c.name}\` ${c.type}${c.nullable ? "" : " NOT NULL"}${c.note ? ` — ${c.note}` : ""}`),
      `- **Primary key:** ${t.primaryKey}`,
      ...t.foreignKeys.map((f) => `- **Foreign key:** ${f}`),
      ...t.unique.map((u) => `- **Unique:** ${u}`),
    ].join("\n"),
  );
  return ["## Stockroom sales schema (3NF)", "", "```mermaid", ER_DIAGRAM, "```", "", ...parts].join("\n\n");
}

export interface ServerDeps {
  /** Neon through Hyperdrive, as app_rw; every query goes through sales.forTenant(). */
  sales: SalesDb;
  /** The auth database, read only by list_company_members. */
  db: D1Database;
  /** Who is calling, for which company, with which role: from the verified token + D1. */
  tenant: TenantContext;
  /** Seals list_orders cursors to this company and user. */
  cursors: CursorSealer;
  /** The company's people (Better Auth's tables, through its adapter). */
  members: MemberDirectory;
  /** Workers KV: the per-company settings cache. */
  settingsCache: KVNamespace;
}

/**
 * Builds a fresh MCP server for one request, for one verified caller. Every
 * tool works only inside `tenant.orgId`; no tool takes a user or company ID,
 * and no tool accepts SQL. Nothing is kept after the request.
 */
export function buildServer({ sales, db, tenant, cursors, members, settingsCache }: ServerDeps): McpServer {
  const server = new McpServer({ name: "stockroom-sales", version: "7.0.0" });
  // Every read runs in a READ ONLY transaction scoped to the caller's company.
  const read = <T>(work: (tx: Tx) => Promise<T>) => sales.forTenant(tenant, work, { readOnly: true });
  // The ids every log line of this request carries.
  const who = { requestId: tenant.requestId, orgId: tenant.orgId, userId: tenant.userId };

  /**
   * Runs a tool's database work. A rejected order comes back as its own clear
   * message. Any other Postgres failure gives the model a short recoverable
   * message, and only the error's code and message go to the Worker's logs:
   * never the rows, the parameters or the SQL (book lesson 19.10).
   */
  async function fromDatabase<T>(tool: string, work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof OrderRejected || error instanceof SettingsRejected || error instanceof MemberRejected) return toolError(error.message);
      const code = (error as { code?: unknown }).code;
      logEvent({ event: "db_error", ...who, tool, code: typeof code === "string" ? code : undefined, message: error instanceof Error ? error.message : String(error) }, "error");
      return toolError("The sales database couldn't answer just now. Nothing was changed. Try once more; if it fails again, tell the user the sales data is temporarily unavailable.");
    }
  }

  /**
   * server.registerTool, plus ONE log line per tool call (book lesson 18.12,
   * rule 6): company, user, tool, outcome and duration. Never the inputs or the
   * result. It has registerTool's own type, so every tool below keeps its
   * typed arguments.
   */
  const registerTool = ((name: string, config: unknown, handler: (...args: unknown[]) => Promise<{ isError?: boolean }>) =>
    // `as never`: the wrapper only forwards these, unchanged, to the real registerTool.
    server.registerTool(name, config as never, (async (...args: unknown[]) => {
      const started = Date.now();
      try {
        const result = await handler(...args);
        logEvent({ event: "tool_call", ...who, tool: name, outcome: result?.isError ? "error" : "ok", ms: Date.now() - started });
        return result;
      } catch (error) {
        logEvent({ event: "tool_call", ...who, tool: name, outcome: "failed", ms: Date.now() - started }, "error");
        throw error;
      }
    }) as never)) as unknown as typeof server.registerTool;

  // ── describe_schema ────────────────────────────────────────────────────────
  registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the company's sales database: its five tables (categories, customers, products, orders, order_items), each table's purpose, columns and types, primary and foreign keys, unique and check constraints, and how many rows the user's company has in each. Use it when the user asks how the data is organised, what a table or column means, or why the design is normalized. It returns the design, not business figures: use answer_business_question for those.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ tables: z.array(z.record(z.string(), z.unknown())), erDiagram: z.string() }),
      annotations: { title: "Describe the sales database", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      fromDatabase("describe_schema", async () => {
        const tables = await read((tx) => describeSchema(tx, tenant.orgId));
        return {
          content: [{ type: "text" as const, text: schemaMarkdown(tables) }],
          structuredContent: { tables: tables as unknown as Array<Record<string, unknown>>, erDiagram: ER_DIAGRAM },
        };
      }),
  );

  // ── answer_business_question ───────────────────────────────────────────────
  const questionList = QUESTION_NAMES.map((q) => `${q} (${QUESTIONS[q].about})`).join("; ");
  registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        `Answer one of ten fixed sales questions about the user's own company, from its normalized sales database. Pick the question that matches what the user asked: ${questionList}. ` +
        "Optionally give a period (from and to, both included, as YYYY-MM-DD); without one it covers the last 12 full months. For 'last month', pass that month's first and last day. " +
        "Every figure is in Pakistani rupees (PKR). This tool can't run custom SQL or answer other questions: if none fits, say so and suggest the closest one.",
      inputSchema: z
        .object({
          question: z.enum(QUESTION_NAMES).describe("Which question to answer"),
          from: isoDate.optional().describe("First day of the period, e.g. 2026-11-01"),
          to: isoDate.optional().describe("Last day of the period (included), e.g. 2026-11-30"),
          limit: z.number().int().min(1).max(50).default(10).describe("For ranked lists, how many rows to return (1-50, default 10)"),
        })
        .strict(),
      outputSchema: z.object({
        question: z.string(),
        title: z.string(),
        period: z.object({ from: z.string(), to: z.string() }),
        rows: rowsSchema,
      }),
      annotations: { title: "Answer a sales question", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) => {
      const fallback = defaultPeriod();
      const period = { from: from ?? fallback.from, to: to ?? fallback.to };
      const invalid = periodError(period);
      if (invalid) return toolError(invalid);
      return fromDatabase("answer_business_question", async () => {
        const rows = await read((tx) => answerQuestion(tx, tenant.orgId, question, period, limit));
        const { title } = QUESTIONS[question];
        const text =
          rows.length === 0
            ? `${title}, ${period.from} to ${period.to}: no matching sales in your company for this period.`
            : `${title}, ${period.from} to ${period.to} (PKR):\n\n${markdownTable(rows)}`;
        return { content: [{ type: "text" as const, text }], structuredContent: { question, title, period, rows } };
      });
    },
  );

  // ── compare_designs ────────────────────────────────────────────────────────
  const comparisonList = COMPARISON_NAMES.map((c) => `${c} (${COMPARISONS[c].anomaly})`).join("; ");
  registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized design",
      description:
        `Show why the database is normalized: runs the same check against the old flat sales spreadsheet (staging.flat_sales, one row per order line with customer and product details repeated) and against the normalized tables, and explains the difference. Choose one comparison: ${comparisonList}. ` +
        "Use it when the user asks why the spreadsheet gave inconsistent answers (for example a customer with two cities), what normalization fixed, or what 1NF, 2NF or 3NF mean in practice.",
      inputSchema: z.object({ comparison: z.enum(COMPARISON_NAMES).describe("Which anomaly to demonstrate") }).strict(),
      outputSchema: z.object({
        comparison: z.string(),
        anomaly: z.string(),
        rule: z.string(),
        explanation: z.string(),
        flat: rowsSchema,
        normalized: rowsSchema,
      }),
      annotations: { title: "Compare spreadsheet vs normalized design", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ comparison }) =>
      fromDatabase("compare_designs", async () => {
        const result = await read((tx) => compareDesigns(tx, tenant.orgId, comparison));
        const text = [
          `**${result.anomaly}**: ${result.rule}`,
          "",
          "Flat spreadsheet:",
          markdownTable(result.flat, 10),
          "",
          "Normalized tables:",
          markdownTable(result.normalized, 10),
          "",
          result.explanation,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: result };
      }),
  );

  // ── list_orders ────────────────────────────────────────────────────────────
  registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "Page through the user's company's sales orders, newest first. Each order shows its reference (SO-…), date, customer, city, number of lines, units and total in PKR. " +
        "Optional filters: a period (from/to, YYYY-MM-DD, both included), part of a customer's name, part of a product's name. " +
        "Returns at most `limit` orders (default 10, max 25) plus `matching`, the total number of orders that match. If `next_cursor` is not null there are more: " +
        "call again with the SAME filters and cursor=next_cursor for the next page. Don't page through everything to answer a question about totals: use get_sales_summary or answer_business_question. For one order's lines, use get_order.",
      inputSchema: z
        .object({
          from: isoDate.optional().describe("Only orders on or after this day, e.g. 2026-11-01"),
          to: isoDate.optional().describe("Only orders on or before this day, e.g. 2026-11-30"),
          customer: z.string().trim().min(1).max(120).optional().describe("Part of the customer's name, e.g. 'Al-Noor'"),
          product: z.string().trim().min(1).max(120).optional().describe("Only orders with a product whose name contains this, e.g. 'tea'"),
          limit: z.number().int().min(1).max(25).default(10).describe("Orders per page (1-25, default 10)"),
          cursor: z.string().min(1).max(200).optional().describe("next_cursor from the previous page; omit for the first page"),
        })
        .strict(),
      outputSchema: z.object({
        orders: z.array(
          z.object({ order_ref: z.string(), ordered_at: z.string(), customer: z.string(), city: z.string(), lines: z.number(), units: z.number(), total: z.number() }),
        ),
        matching: z.number(),
        next_cursor: z.string().nullable(),
      }),
      annotations: { title: "List orders", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) return toolError(`The period is backwards: 'from' (${from}) is after 'to' (${to}). Swap them and try again.`);
      const position = cursor ? await cursors.open(tenant, cursor) : null;
      if (cursor && !position) {
        return toolError("That cursor isn't valid here. Use the exact next_cursor from your previous list_orders result, or omit it to start again from the first page.");
      }
      return fromDatabase("list_orders", async () => {
        const found = await read((tx) => listOrders(tx, tenant.orgId, { from, to, customer, product }, limit, position));
        const page = { ...found, nextCursor: found.nextPosition ? await cursors.seal(tenant, found.nextPosition) : null };
        const shown = page.orders.length;
        const text =
          shown === 0
            ? cursor
              ? "No more orders: that was the last page."
              : "No orders in your company match these filters."
            : `${shown} order(s) of ${page.matching} matching (PKR), newest first:\n\n${markdownTable(page.orders as unknown as Array<Record<string, unknown>>, 25)}` +
              // The cursor goes in the TEXT too, not only in structuredContent:
              // Claude reads the text, and without the cursor it re-fetched a
              // bigger first page instead of paging (found in client testing).
              (page.nextCursor
                ? `\n\nMore orders match. For the next page, call list_orders again with the same filters and cursor: "${page.nextCursor}"`
                : "\n\nThat's all of them: there is no next page.");
        return { content: [{ type: "text" as const, text }], structuredContent: { orders: page.orders, matching: page.matching, next_cursor: page.nextCursor } };
      });
    },
  );

  // ── get_order ──────────────────────────────────────────────────────────────
  registerTool(
    "get_order",
    {
      title: "Get one order",
      description:
        "Show one order of the user's company by its reference (for example SO-1042): date, customer, and every line with product, quantity, the unit price actually paid, and the total in PKR.",
      inputSchema: z.object({ order_ref: z.string().trim().regex(/^SO-\d{1,9}$/, "An order reference looks like SO-1042").describe("The order reference, e.g. SO-1042") }).strict(),
      outputSchema: z.object({
        order_ref: z.string(),
        ordered_at: z.string(),
        customer: z.string(),
        email: z.string(),
        city: z.string(),
        lines: z.array(z.object({ line_no: z.number(), product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
      }),
      annotations: { title: "Get one order", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ order_ref }) =>
      fromDatabase("get_order", async () => {
        const order = await read((tx) => getOrder(tx, tenant.orgId, order_ref));
        // The SAME words whether the order doesn't exist or belongs to another
        // company, so the answer never reveals that another company has it.
        if (!order) return toolError(notFound(order_ref));
        return { content: [{ type: "text" as const, text: orderText(order) }], structuredContent: { ...order } };
      }),
  );

  // ── get_sales_summary ──────────────────────────────────────────────────────
  registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Totals of the user's company's sales for a period, grouped by month, by product or by customer, plus the overall number of orders and revenue in PKR. " +
        "Use it for 'how much did we sell…', 'sales by month', 'which products/customers…'. Without a period it covers the last 12 full months. " +
        "Groups by product or customer come ranked by revenue, highest first, at most `limit` rows.",
      inputSchema: z
        .object({
          group_by: z.enum(["month", "product", "customer"]).describe("How to group the totals"),
          from: isoDate.optional().describe("First day of the period, e.g. 2026-01-01"),
          to: isoDate.optional().describe("Last day of the period (included), e.g. 2026-06-30"),
          limit: z.number().int().min(1).max(50).default(12).describe("For product or customer groups, how many rows (1-50, default 12)"),
        })
        .strict(),
      outputSchema: z.object({
        group_by: z.string(),
        period: z.object({ from: z.string(), to: z.string() }),
        totals: z.object({ orders: z.number(), revenue: z.number() }),
        rows: rowsSchema,
      }),
      annotations: { title: "Sales summary", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ group_by, from, to, limit }) => {
      const fallback = defaultPeriod();
      const period = { from: from ?? fallback.from, to: to ?? fallback.to };
      const invalid = periodError(period);
      if (invalid) return toolError(invalid);
      // Reuses the step 5 questions: one company, one period, fixed SQL.
      const question = ({ month: "monthly_revenue", product: "top_products", customer: "best_customers" } as const)[group_by];
      return fromDatabase("get_sales_summary", async () => {
        const { rows, totals } = await read(async (tx) => ({
          rows: await answerQuestion(tx, tenant.orgId, question, period, limit),
          totals: (await answerQuestion(tx, tenant.orgId, "average_order_value", period, 1))[0] ?? {},
        }));
        const t = { orders: Number(totals.orders ?? 0), revenue: Number(totals.revenue ?? 0) };
        const text =
          t.orders === 0
            ? `No sales in your company from ${period.from} to ${period.to}.`
            : `Sales by ${group_by}, ${period.from} to ${period.to}: ${t.orders} orders, PKR ${t.revenue.toLocaleString("en-US")} in all.\n\n${markdownTable(rows, 50)}`;
        return { content: [{ type: "text" as const, text }], structuredContent: { group_by, period, totals: t, rows } };
      });
    },
  );

  // ── create_order (the one write) ───────────────────────────────────────────
  registerTool(
    "create_order",
    {
      title: "Record a new order",
      description:
        "Record a new sales order for the user's company: an existing customer (exact name or email) and 1-20 lines, each an existing product (exact name) and a quantity. " +
        "Each line is priced at the product's current list price; you never send prices. The whole order is saved in one transaction, so it is either saved completely or not at all, and it gets the next order reference (SO-…). " +
        "It doesn't create customers or products. Before calling, confirm the customer, products and quantities with the user, and call it once per order: calling it again records a second order.",
      inputSchema: z
        .object({
          customer: z.string().trim().min(1).max(120).describe("The customer's exact name or email, e.g. 'Al-Noor Traders'"),
          items: z
            .array(
              z
                .object({
                  product: z.string().trim().min(1).max(120).describe("Exact product name, e.g. 'Black tea 950g'"),
                  quantity: z.number().int().min(1).max(10_000).describe("Units, 1-10000"),
                })
                .strict(),
            )
            .min(1)
            .max(20)
            .refine((items) => new Set(items.map((i) => i.product.toLowerCase())).size === items.length, "Each product may appear only once: add up its quantities in one line")
            .describe("The order lines"),
          ordered_at: isoDate.optional().describe("The order date, YYYY-MM-DD; defaults to today. Not in the future."),
        })
        .strict(),
      outputSchema: z.object({
        order_ref: z.string(),
        ordered_at: z.string(),
        customer: z.string(),
        email: z.string(),
        city: z.string(),
        lines: z.array(z.object({ line_no: z.number(), product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
      }),
      // Not read-only, and not idempotent: each call records one more order.
      // Not destructive: it only adds, never changes or removes anything.
      annotations: { title: "Record a new order", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, items, ordered_at }) => {
      const today = new Date().toISOString().slice(0, 10);
      const orderedAt = ordered_at ?? today;
      if (orderedAt > today) return toolError(`The order date ${orderedAt} is in the future. Use today (${today}) or an earlier day.`);
      if (Date.parse(today) - Date.parse(orderedAt) > MAX_PERIOD_DAYS * 86_400_000) {
        return toolError(`The order date ${orderedAt} is more than 3 years ago. Check the date with the user.`);
      }
      return fromDatabase("create_order", async () => {
        // One read-WRITE transaction for this company: customer and product
        // lookups, the order number, the order and all its lines, or nothing.
        const order = await sales.forTenant(tenant, (tx) => createOrder(tx, tenant.orgId, { customer, items, orderedAt }));
        logEvent({ event: "order_created", ...who, lines: order.lines.length }); // no names, no amounts
        return { content: [{ type: "text" as const, text: `Saved. ${orderText(order)}` }], structuredContent: { ...order } };
      });
    },
  );

  // ── Admin-only: who is in my company? (from step 4) ────────────────────────
  // Listed for everyone (so a member learns why they can't use it), but the
  // role is checked on every call, from D1, not from the token.
  registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's company, with their name, email, role and when they joined. Only company admins may use this; for a member it returns an error saying so. Use it when an admin asks who is in their company or team.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string(), joinedAt: z.string() })),
      }),
      annotations: { title: "List company members", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      if (tenant.role !== "admin") {
        return toolError(
          `Forbidden: only company admins can list members, and your role in this company is '${tenant.role}'. Ask an admin of your company if you need the member list.`,
        );
      }
      const { results } = await db
        .prepare(
          `SELECT u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
             FROM "member" m JOIN "user" u ON u."id" = m."userId"
            WHERE m."organizationId" = ?
            ORDER BY m."createdAt" ASC
            LIMIT 200`,
        )
        .bind(tenant.orgId)
        .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
      const members = results.map((r) => ({ ...r, joinedAt: new Date(r.joinedAt).toISOString() }));
      const text = `${members.length} member(s):\n` + members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { members } };
    },
  );

  // ── Company tools (step 7) ─────────────────────────────────────────────────
  // The company is always the one this connection was made for. Admin-only
  // tools are listed for everyone, and the role is checked on every call.
  const adminsOnly = (what: string) =>
    toolError(
      `Forbidden: only company admins can ${what}, and your role in this company is '${tenant.role}'. Ask an admin of your company to do it.`,
    );

  registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the user belongs to, with their role in each, and which one this connection is working in. " +
        "A connection always works in ONE company, chosen when the user connected. No tool can switch it: to work in another company, the user reconnects the connector (or adds it again) and picks that company when asked.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })) }),
      annotations: { title: "List my companies", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const companies = await members.myCompanies(tenant);
      const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? " ← this connection" : ""}`);
      const text =
        `You belong to ${companies.length} compan${companies.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}` +
        (companies.length > 1 ? "\n\nTo work in another one, reconnect the connector and pick it when asked. This connection stays in the current company." : "");
      return { content: [{ type: "text" as const, text }], structuredContent: { companies } };
    },
  );

  const settingsShape = z.object({
    currency: z.enum(CURRENCIES),
    fiscal_year_start_month: z.number().int(),
    sales_threshold: z.number(),
    updated_at: z.string(),
  });
  const settingsText = (s: CompanySettings) =>
    [
      `Currency: ${s.currency}`,
      `Fiscal year starts in: ${new Date(Date.UTC(2000, s.fiscal_year_start_month - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" })}`,
      `Large-sale threshold: ${s.currency} ${s.sales_threshold.toLocaleString("en-US")}`,
      `Last changed: ${s.updated_at}`,
    ].join("\n");

  registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the user's company settings: its reporting currency, the month its fiscal year starts, and the threshold above which an order counts as a large sale. Any member may read them. Use them when the user asks about the fiscal year, large orders, or which currency the company reports in.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ settings: settingsShape.nullable() }),
      annotations: { title: "Get company settings", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      fromDatabase("get_company_settings", async () => {
        const settings = await getSettings(sales, settingsCache, tenant);
        const text = settings
          ? `Your company's settings:\n${settingsText(settings)}`
          : "Your company hasn't set its settings yet. A company admin can set them with update_company_settings (currency, fiscal year start month and large-sale threshold).";
        return { content: [{ type: "text" as const, text }], structuredContent: { settings } };
      }),
  );

  registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the user's company settings. Company admins only; for a member it returns an error saying so. " +
        "Give only what changes. The very first time, all three are needed: currency (PKR, USD, AED, SAR, GBP or EUR), fiscal_year_start_month (1 = January … 7 = July) and sales_threshold (orders at or above this amount, in the company's currency, count as large sales). " +
        "Confirm the new values with the user before calling it.",
      inputSchema: z
        .object({
          currency: z.enum(CURRENCIES).optional().describe("Reporting currency, e.g. PKR"),
          fiscal_year_start_month: z.number().int().min(1).max(12).optional().describe("Month the fiscal year starts: 1 = January, 7 = July"),
          sales_threshold: z.number().min(0).max(1_000_000_000_000).multipleOf(0.01).optional().describe("Large-sale threshold in the company's currency, e.g. 50000"),
        })
        .strict()
        .refine((v) => v.currency !== undefined || v.fiscal_year_start_month !== undefined || v.sales_threshold !== undefined, "Give at least one setting to change."),
      outputSchema: z.object({ settings: settingsShape }),
      annotations: { title: "Update company settings", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (change) => {
      if (tenant.role !== "admin") return adminsOnly("change company settings");
      return fromDatabase("update_company_settings", async () => {
        const settings = await saveSettings(sales, settingsCache, tenant, change);
        return { content: [{ type: "text" as const, text: `Saved. Your company's settings are now:\n${settingsText(settings)}` }], structuredContent: { settings } };
      });
    },
  );

  registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite someone to the user's company by email, as a member (default) or an admin. Company admins only. " +
        "Stockroom sends no email: this returns an invitation link that the admin passes on to the person themselves. The link works for 48 hours, only once, and only for someone signed in with that exact email address. Inviting the same email again replaces the old link.",
      inputSchema: z
        .object({
          email: z.string().trim().toLowerCase().email().max(254).describe("The person's email address"),
          role: z.enum(["member", "admin"]).default("member").describe("member (default) or admin"),
        })
        .strict(),
      outputSchema: z.object({ email: z.string(), role: z.string(), link: z.string(), expires_at: z.string() }),
      annotations: { title: "Invite a member", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      if (tenant.role !== "admin") return adminsOnly("invite people");
      return fromDatabase("invite_member", async () => {
        const { link, expiresAt } = await members.invite(tenant, email, role);
        logEvent({ event: "member_invited", ...who, role }); // no email in the logs
        const text = `Invitation created for ${email} as ${role}. Give them this link (it expires ${expiresAt}, and works only when they sign in with ${email}):\n${link}`;
        return { content: [{ type: "text" as const, text }], structuredContent: { email, role, link, expires_at: expiresAt } };
      });
    },
  );

  registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove someone from the user's company, by their email. Company admins only. They lose access to the company's data on their very next request, and must be invited again to come back. " +
        "An admin can't remove themselves, and the company's only admin can't be removed. Always confirm with the user, naming the person, before calling it.",
      inputSchema: z.object({ email: z.string().trim().toLowerCase().email().max(254).describe("The member's email address") }).strict(),
      outputSchema: z.object({ removed: z.object({ name: z.string(), email: z.string(), role: z.string() }) }),
      annotations: { title: "Remove a member", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }) => {
      if (tenant.role !== "admin") return adminsOnly("remove people");
      return fromDatabase("remove_member", async () => {
        const removed = await members.remove(tenant, email);
        logEvent({ event: "member_removed", ...who, role: removed.role }); // no email in the logs
        return {
          content: [{ type: "text" as const, text: `Removed ${removed.name} (${email}, ${removed.role}) from your company. Their next request is refused.` }],
          structuredContent: { removed: { name: removed.name, email, role: removed.role } },
        };
      });
    },
  );

  // ── Resource: the schema, as Markdown with the ER diagram (step 3 primitive) ─
  // The user or app attaches it on purpose, e.g. before asking about the design.
  server.registerResource(
    "sales-schema",
    "stockroom://schema",
    {
      title: "Sales database schema",
      description: "The normalized sales schema: ER diagram (Mermaid), tables, columns and keys, with your company's row counts.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: schemaMarkdown(await read((tx) => describeSchema(tx, tenant.orgId))) }],
    }),
  );

  // ── Prompt: sales_review (step 3 primitive) ────────────────────────────────
  server.registerPrompt(
    "sales_review",
    {
      title: "Review sales for a period",
      description: "A short sales review: revenue trend, best customers and products, slow movers and customers to call.",
      argsSchema: z.object({
        period: z.enum(["last_month", "last_quarter", "last_12_months"]).describe("Which period to review"),
      }),
    },
    async ({ period }) => ({
      description: `Sales review for ${period.replaceAll("_", " ")}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Please review our sales for the ${period.replaceAll("_", " ")}. Work out the exact first and last day of that period from today's date.`,
              "",
              "Use the answer_business_question tool with that from and to for: monthly_revenue, average_order_value, best_customers, top_products, slow_movers and inactive_customers.",
              "",
              "Then write: (1) the revenue trend in two sentences, (2) the top 3 customers and products, (3) products to promote or drop, (4) customers to call this week and why. Use only figures the tool returned, in PKR, and say which period they cover.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}
