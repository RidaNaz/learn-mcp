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
  type Sql,
  type TableInfo,
} from "./sales";
import type { Tenant } from "./tenant";

/** A recoverable error: the model reads the message and can try again. */
function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

/**
 * Runs a database read. If Postgres fails, the model gets a short recoverable
 * message, and the details (which can name tables or SQL) go only to the
 * Worker's logs, never into the conversation.
 */
async function fromDatabase<T>(tool: string, read: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await read();
  } catch (error) {
    console.error(JSON.stringify({ event: "db_error", tool, message: error instanceof Error ? error.message : String(error) }));
    return toolError("The sales database couldn't answer just now. Try once more; if it fails again, tell the user the sales data is temporarily unavailable.");
  }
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
  /** Neon, as the read-only app_reader role. */
  sql: Sql;
  /** The auth database, read only by list_company_members. */
  db: D1Database;
  /** Who is calling, for which company, with which role: from the verified token + D1. */
  tenant: Tenant;
}

/**
 * Builds a fresh MCP server for one request, for one verified caller. Every
 * tool works only inside `tenant.orgId`; no tool takes a user or company ID,
 * and no tool accepts SQL. Nothing is kept after the request.
 */
export function buildServer({ sql, db, tenant }: ServerDeps): McpServer {
  const server = new McpServer({ name: "stockroom-sales", version: "5.0.0" });

  // ── describe_schema ────────────────────────────────────────────────────────
  server.registerTool(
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
        const tables = await describeSchema(sql, tenant.orgId);
        return {
          content: [{ type: "text" as const, text: schemaMarkdown(tables) }],
          structuredContent: { tables: tables as unknown as Array<Record<string, unknown>>, erDiagram: ER_DIAGRAM },
        };
      }),
  );

  // ── answer_business_question ───────────────────────────────────────────────
  const questionList = QUESTION_NAMES.map((q) => `${q} (${QUESTIONS[q].about})`).join("; ");
  server.registerTool(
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
      if (period.from > period.to) {
        return toolError(`The period is backwards: 'from' (${period.from}) is after 'to' (${period.to}). Swap them and try again.`);
      }
      const days = (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000;
      if (days > MAX_PERIOD_DAYS) {
        return toolError(`The period is ${Math.round(days)} days long; the maximum is 3 years. Ask for a shorter period.`);
      }
      return fromDatabase("answer_business_question", async () => {
        const rows = await answerQuestion(sql, tenant.orgId, question, period, limit);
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
  server.registerTool(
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
        const result = await compareDesigns(sql, tenant.orgId, comparison);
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

  // ── Admin-only: who is in my company? (from step 4) ────────────────────────
  // Listed for everyone (so a member learns why they can't use it), but the
  // role is checked on every call, from D1, not from the token.
  server.registerTool(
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
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: schemaMarkdown(await describeSchema(sql, tenant.orgId)) }],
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
