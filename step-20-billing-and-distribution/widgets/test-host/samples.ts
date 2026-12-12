/**
 * Sample tool results for the local test host (widgets/test-host). Made-up
 * data in the same shapes the server returns (src/widget-data.ts), including
 * a name with HTML in it, to check the widgets show it as text.
 */
import type { OrderDetailData, OrderFormData, OrdersPage, SalesSummary } from "../../src/widget-data.ts";

export const ordersPage1: OrdersPage = {
  orders: [
    { order_ref: "SO-1219", ordered_at: "2026-11-28", customer: "Al-Noor Traders", city: "Lahore", lines: 3, units: 42, total: 18_450 },
    { order_ref: "SO-1218", ordered_at: "2026-11-27", customer: "City Mart", city: "Karachi", lines: 1, units: 10, total: 2_500 },
    { order_ref: "SO-1217", ordered_at: "2026-11-25", customer: '<img src=x onerror="alert(1)"> Bakers', city: "Multan", lines: 2, units: 7, total: 3_120 },
  ],
  matching: 5,
  next_cursor: "sample-cursor",
};

export const ordersPage2: OrdersPage = {
  orders: [
    { order_ref: "SO-1216", ordered_at: "2026-11-20", customer: "Green Valley Store", city: "Islamabad", lines: 4, units: 60, total: 25_900 },
    { order_ref: "SO-1215", ordered_at: "2026-11-18", customer: "City Mart", city: "Karachi", lines: 2, units: 12, total: 4_100 },
  ],
  matching: 5,
  next_cursor: null,
};

export const orderDetail: OrderDetailData = {
  order_ref: "SO-1219",
  ordered_at: "2026-11-28",
  customer: "Al-Noor Traders",
  email: "orders@example.test",
  city: "Lahore",
  lines: [
    { line_no: 1, product: "Black tea 950g", quantity: 20, unit_price: 650, line_total: 13_000 },
    { line_no: 2, product: "Sugar 1kg", quantity: 20, unit_price: 180, line_total: 3_600 },
    { line_no: 3, product: "Cooking oil 1L", quantity: 2, unit_price: 925, line_total: 1_850 },
  ],
  total: 18_450,
};

export const salesByMonth: SalesSummary = {
  group_by: "month",
  period: { from: "2025-12-01", to: "2026-11-30" },
  totals: { orders: 214, revenue: 2_684_300 },
  rows: ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((month, i) => ({
    month,
    orders: 12 + ((i * 7) % 9),
    revenue: 150_000 + ((i * 53_000) % 140_000),
  })),
};

export const salesByProduct: SalesSummary = {
  group_by: "product",
  period: { from: "2025-12-01", to: "2026-11-30" },
  totals: { orders: 214, revenue: 2_684_300 },
  rows: [
    { product: "Black tea 950g", category: "Beverages", units_sold: 1_210, revenue: 786_500 },
    { product: "Cooking oil 1L", category: "Groceries", units_sold: 640, revenue: 592_000 },
    { product: "Basmati rice 5kg (premium, aged two years)", category: "Groceries", units_sold: 210, revenue: 441_000 },
    { product: "Sugar 1kg", category: "Groceries", units_sold: 1_900, revenue: 342_000 },
  ],
};

export const orderForm: OrderFormData = {
  customers: [
    { name: "Al-Noor Traders", city: "Lahore" },
    { name: "City Mart", city: "Karachi" },
    { name: "Green Valley Store", city: "Islamabad" },
  ],
  products: [
    { name: "Black tea 950g", list_price: 650 },
    { name: "Cooking oil 1L", list_price: 925 },
    { name: "Sugar 1kg", list_price: 180 },
  ],
  truncated: false,
};
