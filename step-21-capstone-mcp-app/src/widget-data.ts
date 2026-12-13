/**
 * The structured results the widgets draw (step 9). One Zod schema each: the
 * server uses it as the tool's outputSchema (so every result is checked), and
 * the widgets import only its TYPE (`import type`), so no Zod code goes into
 * the widget bundles. If a field changes here, the widget type-check fails.
 *
 * Step 21: the sales schemas were removed with the sales tools. The inventory
 * screens' schemas are added next to the widgets in phase E.
 */
import { z } from "zod";

/** One headline number on a KpiCards screen. */
export const kpiCard = z.object({
  label: z.string(),
  /** A number is shown by `unit`; a text value (a product name) is shown as it is. */
  value: z.union([z.number(), z.string()]),
  unit: z.enum(["money", "count", "text"]),
  /** Change against the previous period, in percent; null when there was nothing to compare with. */
  change_pct: z.number().nullable().optional(),
  note: z.string().optional(),
});

/** A row of headline numbers → the KpiCards widget. */
export const kpiCards = z.object({
  title: z.string(),
  /** The company's currency code (PKR, USD …), for the cards whose unit is "money". */
  currency: z.string().optional(),
  period: z.object({ from: z.string(), to: z.string() }).optional(),
  cards: z.array(kpiCard),
});

/** One product's stock, for the stock table (get_stock_levels and list_low_stock). */
export const stockRow = z.object({
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  supplier: z.string(),
  lead_time_days: z.number(),
  on_hand: z.number(),
  on_order: z.number(),
  reorder_point: z.number(),
  reorder_quantity: z.number(),
  unit_cost: z.number(),
  status: z.enum(["ok", "low", "out"]),
});

/** A page of stock rows → the StockTable widget. */
export const stockPage = z.object({
  title: z.string(),
  /** The tool that made this page, so "Show more" can call the same one with the same filters. */
  tool: z.string(),
  currency: z.string().optional(),
  rows: z.array(stockRow),
  matching: z.number(),
  next_cursor: z.string().nullable(),
});

export const poLine = z.object({
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  quantity: z.number(),
  unit_cost: z.number(),
  received_quantity: z.number(),
  line_total: z.number(),
});

/** One purchase order with its lines → the PurchaseOrderCard widget. */
export const purchaseOrder = z.object({
  ref: z.string(),
  status: z.enum(["draft", "submitted", "approved", "received", "cancelled"]),
  supplier: z.string(),
  lead_time_days: z.number(),
  notes: z.string().nullable(),
  created_at: z.string(),
  submitted_at: z.string().nullable(),
  approved_at: z.string().nullable(),
  received_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  total: z.number(),
  lines: z.array(poLine),
});

export const purchaseOrderCard = z.object({ currency: z.string().optional(), order: purchaseOrder });

export type StockRow = z.infer<typeof stockRow>;
export type StockPageData = z.infer<typeof stockPage>;
export type PurchaseOrderData = z.infer<typeof purchaseOrder>;
export type PurchaseOrderCardData = z.infer<typeof purchaseOrderCard>;
export type KpiCard = z.infer<typeof kpiCard>;
export type KpiCardsData = z.infer<typeof kpiCards>;
