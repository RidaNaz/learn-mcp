/**
 * Year-end sales reports (step 13): the table's SQL, one month's totals, and
 * the year's summary. The Workflow in report-workflow.ts calls these one step
 * at a time; the tools in server.ts read and start reports with them.
 *
 * Every function takes a `Tx` from forTenant(), so row-level security limits
 * it to one company, and every query also names org_id itself.
 */
import { z } from "zod";
import type { Tx } from "./db";

/** How many products and customers the summary lists. */
export const TOP_N = 10;
/** A user may have at most this many reports being built at once. */
export const MAX_RUNNING_REPORTS = 3;
/** The oldest year a report may cover (the table allows 2000 to 2100). */
export const OLDEST_REPORT_YEAR = 2000;

export type ReportStatus = "running" | "awaiting_approval" | "published" | "refused" | "expired" | "failed";

export const REPORT_SQL = {
  create: `
    INSERT INTO sales_reports (org_id, report_id, started_by, year, as_of)
    VALUES ($1, $2::uuid, $3, $4, $5::date)`,
  /** The report, only if it is this company's. */
  one: `
    SELECT report_id::text AS report_id, started_by, year, to_char(as_of, 'YYYY-MM-DD') AS as_of, status, current_step,
           status_reason, summary, approved_by,
           to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
      FROM sales_reports WHERE org_id = $1 AND report_id = $2::uuid`,
  /** The latest reports this user may see: their own, or every one for an admin ($3 = true). $4 = how many. */
  latest: `
    SELECT report_id::text AS report_id FROM sales_reports
     WHERE org_id = $1 AND ($3 OR started_by = $2) ORDER BY created_at DESC LIMIT $4`,
  running: `
    SELECT count(*)::int AS n FROM sales_reports WHERE org_id = $1 AND started_by = $2 AND status = 'running'`,
  /** Which step a running report is on. Repeating it sets the same value. */
  setStep: `
    UPDATE sales_reports SET current_step = $3, updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'`,
  /**
   * One month's sales, from lines on or before as_of: per product (quantity,
   * orders, revenue in cents) and per customer (orders, revenue in cents).
   * $2 = first day of the month, $3 = first day of the next, $4 = as_of.
   */
  month: `
    WITH lines AS (
      SELECT o.order_id, o.customer_id, oi.product_id, oi.quantity, oi.quantity * oi.unit_price AS amount
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE o.org_id = $1 AND o.ordered_at >= $2::date AND o.ordered_at < $3::date AND o.ordered_at <= $4::date
    )
    SELECT 'product' AS kind, l.product_id::text AS id, p.name, sum(l.quantity)::bigint::text AS quantity,
           count(DISTINCT l.order_id)::int AS orders, round(sum(l.amount) * 100)::bigint::text AS cents
      FROM lines l JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
     GROUP BY l.product_id, p.name
    UNION ALL
    SELECT 'customer', l.customer_id::text, c.name, NULL,
           count(DISTINCT l.order_id)::int, round(sum(l.amount) * 100)::bigint::text
      FROM lines l JOIN customers c ON c.org_id = $1 AND c.customer_id = l.customer_id
     GROUP BY l.customer_id, c.name`,
  /** Saves the finished summary once; a retry finds it saved and changes nothing. */
  save: `
    UPDATE sales_reports SET summary = $3::jsonb, status = 'awaiting_approval', current_step = 'waiting for approval', updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'`,
  /** Publishes a report that is still waiting; a retry finds it published and changes nothing. */
  publish: `
    UPDATE sales_reports SET status = 'published', approved_by = $3, published_at = now(), current_step = 'published', status_reason = NULL, updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'awaiting_approval'`,
  /** Ends a report that hasn't ended yet (running or waiting) with a reason. */
  finish: `
    UPDATE sales_reports SET status = $3, status_reason = $4, current_step = $5, updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status IN ('running', 'awaiting_approval')`,
} as const;

export async function createReport(tx: Tx, orgId: string, reportId: string, startedBy: string, year: number, asOf: string): Promise<void> {
  await tx.rows(REPORT_SQL.create, [orgId, reportId, startedBy, year, asOf]);
}

export async function runningReports(tx: Tx, orgId: string, userId: string): Promise<number> {
  const [row] = await tx.rows<{ n: number }>(REPORT_SQL.running, [orgId, userId]);
  return row?.n ?? 0;
}

export interface ReportRecord {
  report_id: string;
  started_by: string;
  year: number;
  as_of: string;
  status: ReportStatus;
  current_step: string;
  status_reason: string | null;
  summary: ReportSummary | null;
  approved_by: string | null;
  published_at: string | null;
  created_at: string;
}

export async function findReport(tx: Tx, orgId: string, reportId: string): Promise<ReportRecord | null> {
  const [row] = await tx.rows<ReportRecord>(REPORT_SQL.one, [orgId, reportId]);
  return row ?? null;
}

export async function latestReports(tx: Tx, orgId: string, userId: string, isAdmin: boolean, limit: number): Promise<ReportRecord[]> {
  const ids = await tx.rows<{ report_id: string }>(REPORT_SQL.latest, [orgId, userId, isAdmin, limit]);
  const records = await Promise.all(ids.map((r) => findReport(tx, orgId, r.report_id)));
  return records.filter((r): r is ReportRecord => r !== null);
}

export async function setReportStep(tx: Tx, orgId: string, reportId: string, step: string): Promise<void> {
  await tx.rows(REPORT_SQL.setStep, [orgId, reportId, step]);
}

export async function saveReport(tx: Tx, orgId: string, reportId: string, summary: ReportSummary): Promise<void> {
  await tx.rows(REPORT_SQL.save, [orgId, reportId, JSON.stringify(summary)]);
}

/** Returns true if this call published it, false if it was no longer waiting. */
export async function publishReport(tx: Tx, orgId: string, reportId: string, approvedBy: string): Promise<boolean> {
  const rows = await tx.rows(`${REPORT_SQL.publish} RETURNING 1 AS done`, [orgId, reportId, approvedBy]);
  return rows.length > 0;
}

export async function finishReport(tx: Tx, orgId: string, reportId: string, status: "refused" | "expired" | "failed", reason: string, step: string): Promise<void> {
  await tx.rows(REPORT_SQL.finish, [orgId, reportId, status, reason.slice(0, 400), step.slice(0, 80)]);
}

// ── The months a report covers ──────────────────────────────────────────────

export interface MonthRange {
  /** "2026-01" */
  month: string;
  from: string;
  /** The first day of the next month (exclusive). */
  to: string;
}

/**
 * January to December of `year`, but no month after as_of's month. A year
 * still in progress gets the months so far; a future year gets none.
 */
export function reportMonths(year: number, asOf: string): MonthRange[] {
  const [asOfYear, asOfMonth] = asOf.split("-").map(Number) as [number, number];
  const last = year < asOfYear ? 12 : year === asOfYear ? asOfMonth : 0;
  const pad = (n: number) => String(n).padStart(2, "0");
  return Array.from({ length: last }, (_, i) => {
    const m = i + 1;
    const next = m === 12 ? `${year + 1}-01-01` : `${year}-${pad(m + 1)}-01`;
    return { month: `${year}-${pad(m)}`, from: `${year}-${pad(m)}-01`, to: next };
  });
}

// ── One month, then the year ────────────────────────────────────────────────

/** One month's totals, small enough to be a step's saved result. Money in cents (whole numbers add up exactly). */
export interface MonthTotals {
  month: string;
  products: Array<{ id: string; name: string; quantity: number; orders: number; cents: number }>;
  customers: Array<{ id: string; name: string; orders: number; cents: number }>;
}

export async function monthTotals(tx: Tx, orgId: string, range: MonthRange, asOf: string): Promise<MonthTotals> {
  const rows = await tx.rows<{ kind: "product" | "customer"; id: string; name: string; quantity: string | null; orders: number; cents: string }>(
    REPORT_SQL.month,
    [orgId, range.from, range.to, asOf],
  );
  const byName = (a: { name: string; id: string }, b: { name: string; id: string }) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  return {
    month: range.month,
    products: rows.filter((r) => r.kind === "product").map((r) => ({ id: r.id, name: r.name, quantity: Number(r.quantity), orders: r.orders, cents: Number(r.cents) })).sort(byName),
    customers: rows.filter((r) => r.kind === "customer").map((r) => ({ id: r.id, name: r.name, orders: r.orders, cents: Number(r.cents) })).sort(byName),
  };
}

export const reportSummary = z.object({
  year: z.number(),
  as_of: z.string(),
  currency: z.literal("PKR"),
  orders: z.number(),
  revenue: z.number(),
  products_sold: z.number(),
  customers_buying: z.number(),
  by_month: z.array(z.object({ month: z.string(), orders: z.number(), revenue: z.number() })),
  top_products: z.array(z.object({ name: z.string(), quantity: z.number(), orders: z.number(), revenue: z.number() })),
  top_customers: z.array(z.object({ name: z.string(), orders: z.number(), revenue: z.number() })),
});
export type ReportSummary = z.infer<typeof reportSummary>;

/**
 * The year's summary from its months. A pure function: the same months
 * always give the same summary, so the step that runs it is safe to retry.
 * Ties are broken by name, so the order never depends on the database.
 */
export function summarizeYear(year: number, asOf: string, months: MonthTotals[]): ReportSummary {
  const toMoney = (cents: number) => cents / 100;
  const products = new Map<string, { name: string; quantity: number; orders: number; cents: number }>();
  const customers = new Map<string, { name: string; orders: number; cents: number }>();
  const byMonth = months.map((m) => {
    for (const p of m.products) {
      const t = products.get(p.id) ?? { name: p.name, quantity: 0, orders: 0, cents: 0 };
      products.set(p.id, { name: t.name, quantity: t.quantity + p.quantity, orders: t.orders + p.orders, cents: t.cents + p.cents });
    }
    for (const c of m.customers) {
      const t = customers.get(c.id) ?? { name: c.name, orders: 0, cents: 0 };
      customers.set(c.id, { name: t.name, orders: t.orders + c.orders, cents: t.cents + c.cents });
    }
    // Every order has exactly one customer, so the customers' orders add up to the month's.
    return { month: m.month, orders: m.customers.reduce((n, c) => n + c.orders, 0), cents: m.products.reduce((n, p) => n + p.cents, 0) };
  });
  const top = <T extends { name: string; cents: number }>(items: Iterable<T>) =>
    [...items].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name)).slice(0, TOP_N);
  return {
    year,
    as_of: asOf,
    currency: "PKR",
    orders: byMonth.reduce((n, m) => n + m.orders, 0),
    revenue: toMoney(byMonth.reduce((n, m) => n + m.cents, 0)),
    products_sold: products.size,
    customers_buying: customers.size,
    by_month: byMonth.map((m) => ({ month: m.month, orders: m.orders, revenue: toMoney(m.cents) })),
    top_products: top(products.values()).map((p) => ({ name: p.name, quantity: p.quantity, orders: p.orders, revenue: toMoney(p.cents) })),
    top_customers: top(customers.values()).map((c) => ({ name: c.name, orders: c.orders, revenue: toMoney(c.cents) })),
  };
}
