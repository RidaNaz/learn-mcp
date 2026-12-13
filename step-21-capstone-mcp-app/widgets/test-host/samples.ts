/** Sample tool results for the local widget test host (never deployed). */
export const kpis = {
  title: "Inventory overview (sample)",
  cards: [
    { label: "Products below reorder point", value: 4, unit: "count" as const, note: "of 40" },
    { label: "Open purchase orders", value: 3, unit: "count" as const },
    { label: "Stock value", value: 1250000, unit: "money" as const, change_pct: 3.2 },
  ],
};

const row = (sku: string, name: string, supplier: string, on_hand: number, reorder_point: number, status: "ok" | "low" | "out", on_order = 0) => ({
  sku, name, unit: "each", supplier, lead_time_days: supplier === "Al-Noor Foods" ? 5 : 10, on_hand, on_order, reorder_point, reorder_quantity: 50, unit_cost: 450, status,
});

export const stock = {
  title: "Stock levels (sample)",
  tool: "get_stock_levels",
  currency: "PKR",
  rows: [row("RICE-5K", "Basmati rice 5 kg", "Al-Noor Foods", 10, 20, "low", 40), row("OIL-1L", "Cooking oil 1 L", "Al-Noor Foods", 100, 30, "ok"), row("PAINT-W4", "White paint 4 L", "Karachi Paints", 0, 5, "out")],
  matching: 5,
  next_cursor: "sample-cursor",
};

export const stockMore = { ...stock, rows: [row("BRUSH-2", "Paint brush 2 in", "Karachi Paints", 40, 10, "ok"), row("TAPE-1", "Masking tape", "Karachi Paints", 25, 10, "ok")], next_cursor: null };

export const reorder = { ...stock, title: "Low and out-of-stock products (sample)", tool: "list_low_stock", rows: [stock.rows[0]!, stock.rows[2]!], matching: 2, next_cursor: null };

export const order = {
  currency: "PKR",
  order: {
    ref: "PO-00042", status: "draft" as const, supplier: "Al-Noor Foods", lead_time_days: 5, notes: "weekly top-up", created_at: "2026-12-13T08:00:00Z",
    submitted_at: null, approved_at: null, received_at: null, cancelled_at: null, total: 159000,
    lines: [
      { sku: "RICE-5K", name: "Basmati rice 5 kg", unit: "each", quantity: 100, unit_cost: 1500, received_quantity: 0, line_total: 150000 },
      { sku: "OIL-1L", name: "Cooking oil 1 L", unit: "each", quantity: 20, unit_cost: 450, received_quantity: 0, line_total: 9000 },
    ],
  },
};
export const orderSubmitted = { ...order, order: { ...order.order, status: "submitted" as const, submitted_at: "2026-12-13T09:00:00Z" } };
