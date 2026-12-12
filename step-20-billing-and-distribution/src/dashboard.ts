/**
 * The pure parts of the intent-driven dashboard (step 19): no database, no
 * network, so the tests can check every rule without a company. The tools in
 * server.ts fetch the numbers (always for the caller's own company, through
 * the same fixed SQL as the earlier steps) and these helpers shape them.
 */
import type { ColumnKind } from "./widget-data";

export interface Period {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** The period of the same length that ends the day before this one starts: what "the period before" means. */
export function previousPeriod(period: Period): Period {
  const days = Math.round((dayMs(period.to) - dayMs(period.from)) / DAY_MS) + 1;
  const to = dayMs(period.from) - DAY_MS;
  return { from: isoDay(to - (days - 1) * DAY_MS), to: isoDay(to) };
}

/** Change in percent, or null when there is nothing earlier to compare with (never infinity, never a guess). */
export function percentChange(current: number, before: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(before) || before === 0) return null;
  return Math.round(((current - before) / Math.abs(before)) * 1000) / 10;
}

/** "YYYY-MM" plus n months (n may be negative). */
export function addMonths(month: string, n: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Every month from the first to the last, both included. */
export function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  for (let m = first; m <= last && out.length < 60; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** The fewest months of history a trend is drawn from; below this the tool says so instead of guessing. */
export const MIN_FORECAST_MONTHS = 3;
export const MAX_FORECAST_AHEAD = 6;

/**
 * A straight-line trend through the monthly revenue (least squares), carried
 * forward `ahead` months. It is a projection, not a prediction: it knows
 * nothing about seasons, prices or promotions, and the widget and the text
 * both say so. A month with no sales counts as zero, so a gap is not skipped.
 * Returns null when there are fewer than MIN_FORECAST_MONTHS months, or all
 * of them are empty (a trend through nothing is not an answer).
 */
export function linearProjection(
  history: ReadonlyArray<{ month: string; revenue: number }>,
  lastMonth: string,
  ahead: number,
): Array<{ month: string; revenue: number }> | null {
  if (history.length === 0) return null;
  const firstMonth = history.reduce((a, b) => (a < b.month ? a : b.month), history[0]!.month);
  const byMonth = new Map(history.map((h) => [h.month, h.revenue]));
  const months = monthsBetween(firstMonth, lastMonth);
  const y = months.map((m) => Number(byMonth.get(m) ?? 0));
  const n = y.length;
  if (n < MIN_FORECAST_MONTHS || y.every((v) => v === 0)) return null;
  const meanX = (n - 1) / 2;
  const meanY = y.reduce((a, b) => a + b, 0) / n;
  let covariance = 0;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    covariance += (i - meanX) * (y[i]! - meanY);
    variance += (i - meanX) ** 2;
  }
  const slope = covariance / variance;
  const count = Math.min(Math.max(1, Math.trunc(ahead)), MAX_FORECAST_AHEAD);
  return Array.from({ length: count }, (_, k) => ({
    month: addMonths(lastMonth, k + 1),
    // Revenue can't be negative, so a falling trend stops at zero.
    revenue: Math.max(0, Math.round(meanY + slope * (n + k - meanX))),
  }));
}

/** "revenue" → "Revenue", "units_sold" → "Units sold". */
export function labelOf(key: string): string {
  const words = key.replaceAll("_", " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

const MONEY_KEY = /(^|_)(revenue|total|price|amount|value|spent|sales|largest_order)($|_)/;
const DATE_KEY = /(^|_)(date|at|day)($|_)/;

/**
 * How the DataTable should show each column of a fixed question's rows, from
 * the column's name and its values: money columns as PKR, other numbers with
 * thousands separators, dates as they are, everything else as text. Percent
 * columns stay plain numbers (their name says percent).
 */
export function columnsFor(rows: ReadonlyArray<Record<string, unknown>>): Array<{ key: string; label: string; kind: ColumnKind }> {
  const keys = rows.length ? Object.keys(rows[0]!) : [];
  return keys.map((key) => {
    const values = rows.map((r) => r[key]).filter((v) => v !== null && v !== undefined);
    const numeric = values.length > 0 && values.every((v) => typeof v === "number");
    const dateLike = DATE_KEY.test(key) || key.startsWith("last_") || key.startsWith("first_");
    const kind: ColumnKind = numeric ? (MONEY_KEY.test(key) && !key.includes("percent") ? "pkr" : "number") : dateLike ? "date" : "text";
    return { key, label: labelOf(key), kind };
  });
}
