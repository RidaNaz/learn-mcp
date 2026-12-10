/**
 * Pure helpers the widgets share: no React, no DOM, so the Vitest suite can
 * test them in the Workers runtime (test/widgets.test.ts).
 */
import type { ColumnKind, KpiCard, SalesSummary } from "../../src/widget-data.ts";

/** "PKR 12,345" — amounts are whole rupees in every widget. */
export function pkr(amount: number): string {
  return `PKR ${Math.round(amount).toLocaleString("en-US")}`;
}

/** A short PKR for chart axes: 950, 12.5K, 3.2M. */
export function pkrShort(amount: number): string {
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${(amount / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${(amount / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(amount));
}

export interface ChartBar {
  label: string;
  value: number;
  /** Extra detail for the tooltip and the data table, e.g. "14 orders". */
  detail: string;
  /** Step 19: a forecast month, drawn dashed and labelled as a projection. */
  projected?: boolean;
}

/**
 * Turns a get_sales_summary result into bars. The rows' columns depend on
 * group_by (src/sales.ts): month → month, orders, revenue; product → product,
 * category, units_sold, revenue; customer → customer, city, orders, revenue.
 * A row with no usable revenue is skipped rather than drawn as 0.
 */
export function chartBars(summary: SalesSummary): ChartBar[] {
  const labelKey = summary.group_by === "month" ? "month" : summary.group_by === "product" ? "product" : "customer";
  const bars: ChartBar[] = [];
  for (const row of summary.rows) {
    const value = Number(row.revenue);
    const label = row[labelKey];
    if (!Number.isFinite(value) || typeof label !== "string") continue;
    const detail =
      summary.group_by === "product"
        ? `${Number(row.units_sold ?? 0)} units${typeof row.category === "string" ? `, ${row.category}` : ""}`
        : `${Number(row.orders ?? 0)} orders${typeof row.city === "string" ? `, ${row.city}` : ""}`;
    bars.push({ label, value, detail });
  }
  // Months that have not happened yet (get_sales_forecast), after the real ones.
  for (const p of summary.projection ?? []) {
    if (Number.isFinite(p.revenue)) bars.push({ label: p.month, value: p.revenue, detail: "projected", projected: true });
  }
  return bars;
}

/** A "nice" top for the chart's axis: 1, 2 or 5 times a power of ten, at or above max. */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 5, 10]) if (step * power >= max) return step * power;
  return 10 * power;
}

/** The order form's running total: list price × quantity, for lines with a known product. */
export function estimateTotal(lines: Array<{ product: string; quantity: number }>, prices: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const line of lines) {
    const price = prices.get(line.product);
    if (price !== undefined && Number.isInteger(line.quantity) && line.quantity > 0) total += price * line.quantity;
  }
  return Math.round(total * 100) / 100;
}

/** The fields of a get_report_status entry the TaskStatus widget reads (src/server.ts). */
export interface ReportProgressView {
  state: string;
  current_step: string;
  from_month: string;
  to_month: string;
  as_of: string;
}

/** Months from "YYYY-MM" to "YYYY-MM", both included (0 if backwards). */
function monthSpan(from: string, to: string): number {
  const index = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
  return Math.max(0, index(to) - index(from) + 1);
}

/**
 * Real progress for a report, from the Workflow step it is on ("read 2026-05"
 * is month 5 of the period), never a timer: 0 before the first month, all
 * months done once the report is built.
 */
export function reportProgress(view: ReportProgressView): { done: number; total: number; label: string } {
  const lastMonth = view.to_month < view.as_of.slice(0, 7) ? view.to_month : view.as_of.slice(0, 7);
  const total = Math.max(1, monthSpan(view.from_month, lastMonth));
  if (view.state === "awaiting_approval" || view.state === "published") return { done: total, total, label: "Built" };
  if (view.state === "awaiting_confirmation") return { done: 0, total, label: "Waiting for your confirmation" };
  const reading = /^read (\d{4}-\d{2})$/.exec(view.current_step);
  if (reading) {
    const done = Math.min(total, monthSpan(view.from_month, reading[1]!));
    return { done, total, label: `Reading ${reading[1]} (${done} of ${total} months)` };
  }
  return { done: view.current_step === "add up the year" || view.current_step === "save the report" ? total : 0, total, label: view.current_step };
}


/** One table cell as text, by its column's kind. Anything unusable shows as a dash, never as "NaN". */
export function formatCell(value: unknown, kind: ColumnKind): string {
  if (value === null || value === undefined || value === "") return "-";
  if (kind === "pkr" || kind === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) return "-";
    return kind === "pkr" ? pkr(n) : Math.round(n).toLocaleString("en-US");
  }
  return String(value);
}

/** A KPI card's main figure: whole rupees, a plain count, or the text as given. */
export function kpiValue(card: Pick<KpiCard, "value" | "unit">): string {
  if (card.unit === "text" || typeof card.value === "string") return String(card.value);
  return card.unit === "pkr" ? pkr(card.value) : Math.round(card.value).toLocaleString("en-US");
}

/** The change line under a KPI figure, e.g. "+12.5% vs the period before"; no number when there was nothing to compare. */
export function changeLabel(pct: number | null | undefined): { text: string; tone: "up" | "down" | "flat" | "none" } {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return { text: "No earlier period to compare", tone: "none" };
  const rounded = Math.round(pct * 10) / 10;
  if (rounded === 0) return { text: "No change vs the period before", tone: "flat" };
  return { text: `${rounded > 0 ? "+" : ""}${rounded}% vs the period before`, tone: rounded > 0 ? "up" : "down" };
}
