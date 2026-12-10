/**
 * Sales reports (step 13, periods and confirmation from step 14): the table's
 * SQL, one month's totals, and the period's summary. The Workflow in report-workflow.ts calls these one step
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
/** The longest period generate_sales_report covers (the table allows 24 months). */
export const MAX_REPORT_MONTHS = 24;
/** Longer than this, the user who started it must confirm the size first (step 14). */
export const CONFIRM_ABOVE_MONTHS = 12;

export type ReportStatus = "running" | "awaiting_confirmation" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";

export const REPORT_SQL = {
  create: `
    INSERT INTO sales_reports (org_id, report_id, started_by, year, as_of)
    VALUES ($1, $2::uuid, $3, $4, $5::date)`,
  /** Step 14: a report for a run of months. $4 and $5 are the first days of the first and last month. */
  createPeriod: `
    INSERT INTO sales_reports (org_id, report_id, started_by, year, as_of, from_month, to_month)
    VALUES ($1, $2::uuid, $3, extract(year FROM $5::date)::int, $6::date, $4::date, $5::date)`,
  /** The report, only if it is this company's. */
  one: `
    SELECT report_id::text AS report_id, started_by, year, to_char(as_of, 'YYYY-MM-DD') AS as_of, status, current_step,
           -- A step 13 year report has no period columns: it covers its calendar year.
           to_char(coalesce(from_month, make_date(year, 1, 1)), 'YYYY-MM') AS from_month,
           to_char(coalesce(to_month, make_date(year, 12, 1)), 'YYYY-MM') AS to_month, order_count,
           status_reason, summary, approved_by,
           to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
           to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
      FROM sales_reports WHERE org_id = $1 AND report_id = $2::uuid`,
  /** The latest reports this user may see: their own, or every one for an admin ($3 = true). $4 = how many. */
  latest: `
    SELECT report_id::text AS report_id FROM sales_reports
     WHERE org_id = $1 AND ($3 OR started_by = $2) ORDER BY created_at DESC LIMIT $4`,
  running: `
    SELECT count(*)::int AS n FROM sales_reports WHERE org_id = $1 AND started_by = $2 AND status IN ('running', 'awaiting_confirmation')`,
  /** Orders in a period, up to as_of: the size the user confirms. $2 = first day, $3 = first day after, $4 = as_of. */
  orderCount: `
    SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND ordered_at >= $2::date AND ordered_at < $3::date AND ordered_at <= $4::date`,
  /** A long report waits for its starter's confirmation. Repeating it sets the same values. */
  askConfirmation: `
    UPDATE sales_reports SET status = 'awaiting_confirmation', order_count = $3, current_step = 'waiting for your confirmation', updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'`,
  /** The starter said yes: back to running. A retry finds it running and changes nothing. */
  confirmed: `
    UPDATE sales_reports SET status = 'running', current_step = 'confirmed', updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'awaiting_confirmation'`,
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
     WHERE org_id = $1 AND report_id = $2::uuid AND status IN ('running', 'awaiting_confirmation', 'awaiting_approval')`,
} as const;

export async function createReport(tx: Tx, orgId: string, reportId: string, startedBy: string, year: number, asOf: string): Promise<void> {
  await tx.rows(REPORT_SQL.create, [orgId, reportId, startedBy, year, asOf]);
}

/** Step 14: a report for the months `from` to `to` ("YYYY-MM"). */
export async function createPeriodReport(tx: Tx, orgId: string, reportId: string, startedBy: string, from: string, to: string, asOf: string): Promise<void> {
  await tx.rows(REPORT_SQL.createPeriod, [orgId, reportId, startedBy, `${from}-01`, `${to}-01`, asOf]);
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
  /** "YYYY-MM": the first and last month covered. */
  from_month: string;
  to_month: string;
  /** Orders counted before asking for confirmation (long reports only). */
  order_count: number | null;
  status: ReportStatus;
  current_step: string;
  status_reason: string | null;
  summary: ReportSummary | null;
  approved_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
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

/** Returns true if this call ended it, false if it had already ended. */
export async function finishReport(tx: Tx, orgId: string, reportId: string, status: "refused" | "expired" | "failed" | "cancelled", reason: string, step: string): Promise<boolean> {
  const rows = await tx.rows(`${REPORT_SQL.finish} RETURNING 1 AS done`, [orgId, reportId, status, reason.slice(0, 400), step.slice(0, 80)]);
  return rows.length > 0;
}

export async function countOrders(tx: Tx, orgId: string, months: MonthRange[], asOf: string): Promise<number> {
  if (months.length === 0) return 0;
  const [row] = await tx.rows<{ n: number }>(REPORT_SQL.orderCount, [orgId, months[0]!.from, months.at(-1)!.to, asOf]);
  return row?.n ?? 0;
}

export async function askConfirmation(tx: Tx, orgId: string, reportId: string, orders: number): Promise<void> {
  await tx.rows(REPORT_SQL.askConfirmation, [orgId, reportId, orders]);
}

export async function markConfirmed(tx: Tx, orgId: string, reportId: string): Promise<void> {
  await tx.rows(REPORT_SQL.confirmed, [orgId, reportId]);
}

// ── The months a report covers ──────────────────────────────────────────────

export interface MonthRange {
  /** "2026-01" */
  month: string;
  from: string;
  /** The first day of the next month (exclusive). */
  to: string;
}

/** "2026-03" as a count of months, so periods are easy to add up. */
const monthIndex = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return y * 12 + (m - 1);
};
const monthName = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;

/** How many months `from` to `to` ("YYYY-MM") covers, both included; 0 if backwards. */
export function monthsBetween(from: string, to: string): number {
  return Math.max(0, monthIndex(to) - monthIndex(from) + 1);
}

/**
 * The months `from` to `to` ("YYYY-MM"), but none after as_of's month: a
 * period still in progress gets the months so far; a future one gets none.
 */
export function periodMonths(from: string, to: string, asOf: string): MonthRange[] {
  const last = Math.min(monthIndex(to), monthIndex(asOf.slice(0, 7)));
  const months: MonthRange[] = [];
  for (let i = monthIndex(from); i <= last; i++) {
    months.push({ month: monthName(i), from: `${monthName(i)}-01`, to: `${monthName(i + 1)}-01` });
  }
  return months;
}

/** January to December of `year` (the step 13 year report), up to as_of. */
export function reportMonths(year: number, asOf: string): MonthRange[] {
  return periodMonths(`${year}-01`, `${year}-12`, asOf);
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
  // Step 14: the months covered ("YYYY-MM"). A step 13 year report has none.
  from: z.string().optional(),
  to: z.string().optional(),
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

/** Step 14: a period's summary, the same as a year's plus the months it covers. */
export function summarizePeriod(from: string, to: string, asOf: string, months: MonthTotals[]): ReportSummary {
  return { ...summarizeYear(Number(to.slice(0, 4)), asOf, months), from, to };
}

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
