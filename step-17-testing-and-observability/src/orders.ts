/**
 * Orders: page through them, read one, and record a new one.
 *
 * Same rules as sales.ts: fixed SQL, values as $n parameters, `org_id = $1`
 * in every statement (the company from the verified token), and every call
 * runs on a `Tx` from forTenant(), so row-level security applies as well.
 */
import type { Tx } from "./db";
import { recordOrderEvents, type EventCause, type RecordedEvent } from "./outbox";

// ── Paging ──────────────────────────────────────────────────────────────────
// Orders are listed newest first, by (ordered_at, order_id). A page ends at a
// position (the last order on it) and the next page starts strictly after it
// ("keyset" paging): unlike OFFSET it stays fast on page 500, and a new order
// arriving between pages doesn't shift or repeat rows. The position goes to
// the model only as a sealed cursor (cursor.ts).
import type { Position } from "./cursor";

/** "%" and "_" typed by the user are literal characters, not wildcards. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export interface OrderFilters {
  from?: string;
  to?: string;
  customer?: string;
  product?: string;
}

export interface OrderSummaryRow {
  order_ref: string;
  ordered_at: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
}

// $1 org, $2 from, $3 to, $4 customer pattern, $5 product pattern (each may be NULL = no filter).
const ORDER_FILTERS = `
   WHERE o.org_id = $1
     AND ($2::date IS NULL OR o.ordered_at >= $2::date)
     AND ($3::date IS NULL OR o.ordered_at <= $3::date)
     AND ($4::text IS NULL OR cu.name ILIKE $4)
     AND ($5::text IS NULL OR EXISTS (
           SELECT 1 FROM order_items fi
             JOIN products fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
            WHERE fi.org_id = $1 AND fi.order_id = o.order_id AND fp.name ILIKE $5))`;

export const ORDER_SQL = {
  /** One page, newest first. $6/$7 = the cursor position (or NULL), $8 = page size + 1. */
  page: `
    SELECT o.order_ref, to_char(o.ordered_at, 'YYYY-MM-DD') AS ordered_at, cu.name AS customer, cu.city,
           (SELECT count(*)::int FROM order_items i WHERE i.org_id = $1 AND i.order_id = o.order_id) AS lines,
           (SELECT sum(i.quantity)::int FROM order_items i WHERE i.org_id = $1 AND i.order_id = o.order_id) AS units,
           (SELECT round(sum(i.quantity * i.unit_price), 2)::float8 FROM order_items i WHERE i.org_id = $1 AND i.order_id = o.order_id) AS total,
           o.order_id::text AS position_id
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    ${ORDER_FILTERS}
       AND ($6::date IS NULL OR (o.ordered_at, o.order_id) < ($6::date, $7::bigint))
     ORDER BY o.ordered_at DESC, o.order_id DESC
     LIMIT $8`,
  /** How many orders match the filters in all, so the model can say "10 of 217". */
  count: `
    SELECT count(*)::int AS matching
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    ${ORDER_FILTERS}`,
  /** One order and its lines, by its reference. */
  one: `
    SELECT o.order_ref, to_char(o.ordered_at, 'YYYY-MM-DD') AS ordered_at, cu.name AS customer, cu.email, cu.city,
           i.line_no, p.name AS product, i.quantity, i.unit_price::float8 AS unit_price,
           round(i.quantity * i.unit_price, 2)::float8 AS line_total
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE o.org_id = $1 AND o.order_ref = $2
     ORDER BY i.line_no`,
  /** The order form's customer list (step 9): names and cities only, alphabetical. $2 = how many. */
  formCustomers: `SELECT name, city FROM customers WHERE org_id = $1 ORDER BY name LIMIT $2`,
  /** The order form's product list with today's list price, alphabetical. $2 = how many. */
  formProducts: `SELECT name, list_price::float8 AS list_price FROM products WHERE org_id = $1 ORDER BY name LIMIT $2`,
  /** The customer an order is for: by exact email or exact name, ignoring case. */
  customer: `
    SELECT customer_id::text AS customer_id, name
      FROM customers
     WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2))
     ORDER BY customer_id
     LIMIT 2`,
  /** Up to 5 of this company's customers whose name contains the text, to suggest. */
  customerHints: `
    SELECT name FROM customers WHERE org_id = $1 AND name ILIKE $2 ORDER BY name LIMIT 5`,
  /** The products being ordered, by exact name ignoring case, with today's list price. */
  products: `
    SELECT product_id::text AS product_id, name, lower(name) AS key, list_price::float8 AS list_price
      FROM products
     WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
  /** Up to 5 of this company's products whose name contains the text, to suggest. */
  productHints: `
    SELECT name FROM products WHERE org_id = $1 AND name ILIKE $2 ORDER BY name LIMIT 5`,
  /**
   * One order number at a time per company: a lock held until the transaction
   * ends, so two create_order calls can't both take SO-1218.
   */
  lock: `SELECT pg_advisory_xact_lock(hashtext('stockroom:order_ref:' || $1::text))`,
  nextRef: `
    SELECT 'SO-' || (coalesce(max(substring(order_ref FROM 4)::bigint), 1000) + 1) AS order_ref
      FROM orders WHERE org_id = $1`,
  insertOrder: `
    INSERT INTO orders (org_id, order_ref, customer_id, ordered_at, draft_id)
    VALUES ($1, $2, $3::bigint, $4::date, $5::uuid)
    RETURNING order_id::text AS order_id`,
  /** Step 11: the order already saved from this draft, if any (migration 0014). */
  byDraft: `SELECT order_ref FROM orders WHERE org_id = $1 AND draft_id = $2::uuid`,
  /**
   * The lines, with unit_price COPIED from today's list_price inside the
   * database (step 5's design: the price at the time of sale). The model never
   * sends a price.
   */
  insertItems: `
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
    SELECT $1, $2::bigint, x.line_no, p.product_id, x.quantity, p.list_price
      FROM unnest($3::bigint[], $4::int[]) WITH ORDINALITY AS x(product_id, quantity, line_no)
      JOIN products p ON p.org_id = $1 AND p.product_id = x.product_id`,
} as const;

// ── open_order_form (step 9) ────────────────────────────────────────────────

/** At most this many customers and products go to the order form, to keep the payload small. */
export const FORM_LIMIT = 200;

export interface OrderFormOptions {
  customers: Array<{ name: string; city: string }>;
  products: Array<{ name: string; list_price: number }>;
  /** True if the company has more than FORM_LIMIT of either, so the form says the list is cut. */
  truncated: boolean;
}

/** What the order form offers: this company's customers and products only. */
export async function orderFormOptions(tx: Tx, orgId: string): Promise<OrderFormOptions> {
  // One extra row tells us whether the list was cut.
  const customers = await tx.rows<{ name: string; city: string }>(ORDER_SQL.formCustomers, [orgId, FORM_LIMIT + 1]);
  const products = await tx.rows<{ name: string; list_price: number }>(ORDER_SQL.formProducts, [orgId, FORM_LIMIT + 1]);
  return {
    customers: customers.slice(0, FORM_LIMIT),
    products: products.slice(0, FORM_LIMIT),
    truncated: customers.length > FORM_LIMIT || products.length > FORM_LIMIT,
  };
}

// ── list_orders ─────────────────────────────────────────────────────────────

export interface OrderPage {
  orders: OrderSummaryRow[];
  matching: number;
  /** Where the next page starts, or null on the last page. server.ts seals it into a cursor. */
  nextPosition: Position | null;
}

export async function listOrders(tx: Tx, orgId: string, filters: OrderFilters, limit: number, cursor: Position | null): Promise<OrderPage> {
  const filterParams = [
    orgId,
    filters.from ?? null,
    filters.to ?? null,
    filters.customer ? likePattern(filters.customer) : null,
    filters.product ? likePattern(filters.product) : null,
  ];
  // One row more than the page tells us whether there is a next page.
  const rows = await tx.rows<OrderSummaryRow & { position_id: string }>(ORDER_SQL.page, [
    ...filterParams,
    cursor?.d ?? null,
    cursor?.id ?? null,
    limit + 1,
  ]);
  const [{ matching } = { matching: 0 }] = await tx.rows<{ matching: number }>(ORDER_SQL.count, filterParams);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(({ position_id: _, ...order }) => order),
    matching,
    nextPosition: rows.length > limit && last ? { d: last.ordered_at, id: last.position_id } : null,
  };
}

// ── get_order ───────────────────────────────────────────────────────────────

export interface OrderDetail {
  order_ref: string;
  ordered_at: string;
  customer: string;
  email: string;
  city: string;
  lines: Array<{ line_no: number; product: string; quantity: number; unit_price: number; line_total: number }>;
  total: number;
}

/** null when there is no such order IN THIS COMPANY: missing or another company's look the same. */
export async function getOrder(tx: Tx, orgId: string, orderRef: string): Promise<OrderDetail | null> {
  const rows = await tx.rows<{
    order_ref: string;
    ordered_at: string;
    customer: string;
    email: string;
    city: string;
    line_no: number;
    product: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>(ORDER_SQL.one, [orgId, orderRef]);
  const first = rows[0];
  if (!first) return null;
  const lines = rows.map(({ line_no, product, quantity, unit_price, line_total }) => ({ line_no, product, quantity, unit_price, line_total }));
  return {
    order_ref: first.order_ref,
    ordered_at: first.ordered_at,
    customer: first.customer,
    email: first.email,
    city: first.city,
    lines,
    total: Math.round(lines.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100,
  };
}

// ── create_order ────────────────────────────────────────────────────────────

export interface NewOrder {
  customer: string;
  items: Array<{ product: string; quantity: number }>;
  orderedAt: string;
  /** Step 11: the draft this order came from (submit_draft), so a retry can't record it twice. */
  draftId?: string;
}

/** Why an order wasn't created, in words the model can act on. */
export class OrderRejected extends Error {}

/** The one customer a name or email means, or a clear OrderRejected with suggestions. */
export async function findCustomer(tx: Tx, orgId: string, text: string): Promise<{ customer_id: string; name: string }> {
  const customers = await tx.rows<{ customer_id: string; name: string }>(ORDER_SQL.customer, [orgId, text]);
  if (customers.length !== 1) {
    const hints = await tx.rows<{ name: string }>(ORDER_SQL.customerHints, [orgId, likePattern(text.split(/\s+/)[0] ?? "")]);
    throw new OrderRejected(
      customers.length === 0
        ? `No customer called '${text}' in your company. Use an existing customer's exact name or email` +
          (hints.length ? `, e.g. ${hints.map((h) => `'${h.name}'`).join(", ")}.` : ".") +
          " This tool doesn't create new customers."
        : `'${text}' matches more than one customer. Use the customer's email instead.`,
    );
  }
  return customers[0]!;
}

/** The products named (exact names, ignoring case), keyed by lower-case name, or a clear OrderRejected. */
export async function findProducts(tx: Tx, orgId: string, names: string[]): Promise<Map<string, { product_id: string; name: string; key: string; list_price: number }>> {
  const keys = names.map((n) => n.toLowerCase());
  const products = await tx.rows<{ product_id: string; name: string; key: string; list_price: number }>(ORDER_SQL.products, [orgId, keys]);
  const byKey = new Map(products.map((p) => [p.key, p]));
  const missing = names.filter((n) => !byKey.has(n.toLowerCase()));
  if (missing.length) {
    const hints = await tx.rows<{ name: string }>(ORDER_SQL.productHints, [orgId, likePattern(missing[0]!.split(/\s+/)[0] ?? "")]);
    throw new OrderRejected(
      `No product called ${missing.map((m) => `'${m}'`).join(", ")} in your company's catalog. Use the exact product name` +
        (hints.length ? `, e.g. ${hints.map((h) => `'${h.name}'`).join(", ")}.` : ".") +
        " Nothing was saved.",
    );
  }
  return byKey;
}

/** What createOrder returns: the order, and the events written with it (step 15). */
export interface CreatedOrder {
  order: OrderDetail & { alreadySaved?: true };
  /** To publish AFTER the transaction commits. Empty for a draft that was already saved. */
  events: RecordedEvent[];
}

/**
 * Records one order and all its lines, or nothing: the caller runs this in a
 * single forTenant() transaction, so any failure rolls the whole order back.
 *
 * Step 15: it also writes the order's events to the outbox, in that same
 * transaction and under the same company lock (src/outbox.ts). `cause` is
 * required, so no caller can save an order and forget its events.
 */
export async function createOrder(tx: Tx, orgId: string, order: NewOrder, cause: EventCause): Promise<CreatedOrder> {
  const customer = await findCustomer(tx, orgId, order.customer);
  const byKey = await findProducts(tx, orgId, order.items.map((i) => i.product));

  await tx.rows(ORDER_SQL.lock, [orgId]);
  // Under the same lock: if this draft was already saved (a retry after the
  // draft couldn't be cleared), hand back that order instead of a second one.
  if (order.draftId) {
    const [done] = await tx.rows<{ order_ref: string }>(ORDER_SQL.byDraft, [orgId, order.draftId]);
    if (done) {
      const existing = await getOrder(tx, orgId, done.order_ref);
      // Its events were written when it was first saved: none again.
      if (existing) return { order: { ...existing, alreadySaved: true }, events: [] };
    }
  }
  const [{ order_ref } = { order_ref: "" }] = await tx.rows<{ order_ref: string }>(ORDER_SQL.nextRef, [orgId]);
  const [{ order_id } = { order_id: "" }] = await tx.rows<{ order_id: string }>(ORDER_SQL.insertOrder, [orgId, order_ref, customer.customer_id, order.orderedAt, order.draftId ?? null]);
  await tx.rows(ORDER_SQL.insertItems, [
    orgId,
    order_id,
    order.items.map((i) => byKey.get(i.product.toLowerCase())!.product_id),
    order.items.map((i) => i.quantity),
  ]);

  const created = await getOrder(tx, orgId, order_ref);
  if (!created || created.lines.length !== order.items.length) throw new Error("create_order: the new order didn't read back complete.");
  const events = await recordOrderEvents(tx, orgId, created, cause);
  return { order: created, events };
}
