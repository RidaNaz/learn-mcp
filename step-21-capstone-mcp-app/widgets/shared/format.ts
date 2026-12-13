/**
 * Pure helpers the widgets share: no React, no DOM, so the Vitest suite can
 * test them in the Workers runtime (test/widgets.test.ts).
 */
import type { KpiCard } from "../../src/widget-data.ts";

/** "PKR 12,345": an amount in the company's currency, whole units. */
export function money(amount: number, currency = "PKR"): string {
  return `${currency} ${Math.round(amount).toLocaleString("en-US")}`;
}

/** A short amount for axes: 950, 12.5K, 3.2M. */
export function shortAmount(amount: number): string {
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${(amount / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${(amount / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(amount));
}

/** A KPI card's main figure: whole rupees, a plain count, or the text as given. */
export function kpiValue(card: Pick<KpiCard, "value" | "unit">, currency = "PKR"): string {
  if (card.unit === "text" || typeof card.value === "string") return String(card.value);
  return card.unit === "money" ? money(card.value, currency) : Math.round(card.value).toLocaleString("en-US");
}

/** The change line under a KPI figure, e.g. "+12.5% vs the period before"; no number when there was nothing to compare. */
export function changeLabel(pct: number | null | undefined): { text: string; tone: "up" | "down" | "flat" | "none" } {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return { text: "No earlier period to compare", tone: "none" };
  const rounded = Math.round(pct * 10) / 10;
  if (rounded === 0) return { text: "No change vs the period before", tone: "flat" };
  return { text: `${rounded > 0 ? "+" : ""}${rounded}% vs the period before`, tone: rounded > 0 ? "up" : "down" };
}

/** A stock status in words, for the badge (colour alone never carries the meaning). */
export const STATUS_LABEL = { ok: "OK", low: "Low", out: "Out of stock" } as const;

/** A purchase order status in words. */
export const PO_LABEL = { draft: "Draft", submitted: "Waiting for approval", approved: "Approved, awaiting delivery", received: "Received", cancelled: "Cancelled" } as const;

/** The reorder form's lines: a ticked row with a whole-number quantity from 1 to 100,000; anything else is left out. */
export function orderLines(rows: Array<{ sku: string }>, picked: Record<string, boolean>, qty: Record<string, string>): Array<{ sku: string; quantity: number }> {
  return rows.flatMap((r) => {
    const n = Number(qty[r.sku]);
    return picked[r.sku] && Number.isInteger(n) && n >= 1 && n <= 100_000 ? [{ sku: r.sku, quantity: n }] : [];
  });
}
