/**
 * Pure helpers the widgets share: no React, no DOM, so the Vitest suite can
 * test them in the Workers runtime (test/widgets.test.ts).
 */
import type { SalesSummary } from "../../src/widget-data.ts";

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
