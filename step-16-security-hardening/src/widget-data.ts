/**
 * The structured results the widgets draw (step 9). One Zod schema each: the
 * server uses it as the tool's outputSchema (so every result is checked), and
 * the widgets import only its TYPE (`import type`), so no Zod code goes into
 * the widget bundles. If a field changes here, the widget type-check fails.
 */
import { z } from "zod";

/** One order in a list_orders page. */
export const orderRow = z.object({
  order_ref: z.string(),
  ordered_at: z.string(),
  customer: z.string(),
  city: z.string(),
  lines: z.number(),
  units: z.number(),
  total: z.number(),
});

/** list_orders: one page of orders → the OrdersTable widget. */
export const ordersPage = z.object({
  orders: z.array(orderRow),
  matching: z.number(),
  next_cursor: z.string().nullable(),
});

/** get_order and create_order: one order with its lines. */
export const orderDetail = z.object({
  order_ref: z.string(),
  ordered_at: z.string(),
  customer: z.string(),
  email: z.string(),
  city: z.string(),
  lines: z.array(z.object({ line_no: z.number(), product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
  total: z.number(),
});

/** get_sales_summary → the SalesChart widget. Rows depend on group_by (month, product or customer). */
export const salesSummary = z.object({
  group_by: z.string(),
  period: z.object({ from: z.string(), to: z.string() }),
  totals: z.object({ orders: z.number(), revenue: z.number() }),
  rows: z.array(z.record(z.string(), z.unknown())),
});

/** open_order_form → the OrderForm widget: what it may offer, from this company only. */
export const orderFormOptions = z.object({
  customers: z.array(z.object({ name: z.string(), city: z.string() })),
  products: z.array(z.object({ name: z.string(), list_price: z.number() })),
  truncated: z.boolean(),
});

export type OrderRow = z.infer<typeof orderRow>;
export type OrdersPage = z.infer<typeof ordersPage>;
export type OrderDetailData = z.infer<typeof orderDetail>;
export type SalesSummary = z.infer<typeof salesSummary>;
export type OrderFormData = z.infer<typeof orderFormOptions>;
