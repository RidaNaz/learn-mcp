/**
 * Stockroom Inventory's business logic: products, stock levels, suppliers,
 * stock movements and purchase orders. Every function takes a `tx` from
 * forTenant() (src/db.ts), so the company is already set for the transaction
 * and row-level security applies. The SQL is fixed text with $1, $2 … ; no
 * value is ever pasted into it, and the model never sends SQL.
 *
 * Rules kept here:
 *  - the stock level is DERIVED: the sum of an append-only ledger
 *    (stock_movement). Two clerks scanning the same item at once cannot
 *    overwrite each other: each insert runs under a per-product lock, and the
 *    level is checked inside that lock, so stock can never go below zero;
 *  - a purchase order moves only forward (draft, submitted, approved,
 *    received) or to cancelled, and each move is one conditional UPDATE, so
 *    two people acting at once can't both succeed;
 *  - every function also says `org_id = $1`, as a second lock beside the
 *    row-level security policies.
 */
import type { Tx } from "./db";
import type { Role } from "./tenant";

/** Thrown when a request can't be done; the message is for the model, and says what to do next. */
export class InventoryRejected extends Error {}

export const MAX_ORDER_LINES = 20;
export const MAX_QUANTITY = 100_000;
export const STOCK_REASONS = ["receipt", "return", "sale", "adjustment_add", "adjustment_remove", "count"] as const;
export type StockReason = (typeof STOCK_REASONS)[number];
export const STOCK_FILTERS = ["ok", "low", "out", "needs_reorder"] as const;
export type StockFilter = (typeof STOCK_FILTERS)[number];
export const PO_STATUSES = ["draft", "submitted", "approved", "received", "cancelled"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

/** `%`, `_` and `\` mean something in LIKE; a search word should match them literally. */
export const likeEscape = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

// ── Stock levels ────────────────────────────────────────────────────────────

export interface StockRow {
  sku: string;
  name: string;
  unit: string;
  supplier: string;
  lead_time_days: number;
  on_hand: number;
  on_order: number;
  reorder_point: number;
  reorder_quantity: number;
  unit_cost: number;
  status: "ok" | "low" | "out";
}

export interface StockPage {
  rows: StockRow[];
  matching: number;
  nextPosition: string | null;
}

export const STOCK_SQL = `
  WITH base AS (
    SELECT p.id AS pid, p.sku, p.name, p.unit, s.name AS supplier, s.lead_time_days::int AS lead_time_days,
           sl.on_hand, COALESCE(oo.on_order, 0)::int AS on_order,
           p.reorder_point, p.reorder_quantity, p.unit_cost::float8 AS unit_cost,
           CASE WHEN sl.on_hand <= 0 THEN 'out' WHEN sl.on_hand <= p.reorder_point THEN 'low' ELSE 'ok' END AS status
      FROM public.product p
      JOIN public.supplier s ON s.org_id = p.org_id AND s.id = p.supplier_id
      JOIN public.stock_level sl ON sl.org_id = p.org_id AND sl.product_id = p.id
      LEFT JOIN LATERAL (
        SELECT sum(l.quantity - l.received_quantity)::int AS on_order
          FROM public.purchase_order_line l
          JOIN public.purchase_order o ON o.org_id = l.org_id AND o.id = l.po_id
         WHERE l.org_id = p.org_id AND l.product_id = p.id AND o.status IN ('submitted', 'approved')
      ) oo ON true
     WHERE p.org_id = $1 AND p.active
       AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' ESCAPE '\\' OR p.sku ILIKE '%' || $2 || '%' ESCAPE '\\')
       AND ($3::text IS NULL OR s.name ILIKE '%' || $3 || '%' ESCAPE '\\')
  ), picked AS (
    SELECT * FROM base
     WHERE $4::text[] IS NULL OR status = ANY($4::text[])
  )
  SELECT sku, name, unit, supplier, lead_time_days, on_hand, on_order, reorder_point, reorder_quantity, unit_cost, status, pid::text AS pid,
         (SELECT count(*) FROM picked)::int AS matching
    FROM picked
   WHERE ($5::bigint IS NULL OR pid > $5::bigint)
   ORDER BY pid
   LIMIT $6`;

const STATUSES_FOR: Record<StockFilter, string[]> = { ok: ["ok"], low: ["low"], out: ["out"], needs_reorder: ["low", "out"] };

export async function listStock(
  tx: Tx,
  orgId: string,
  filter: { query?: string; supplier?: string; status?: StockFilter },
  limit: number,
  afterId: string | null,
): Promise<StockPage> {
  const found = await tx.rows<StockRow & { pid: string; matching: number }>(STOCK_SQL, [
    orgId,
    filter.query ? likeEscape(filter.query) : null,
    filter.supplier ? likeEscape(filter.supplier) : null,
    filter.status ? STATUSES_FOR[filter.status] : null,
    afterId,
    limit + 1,
  ]);
  const more = found.length > limit;
  const page = found.slice(0, limit);
  return {
    rows: page.map(({ pid: _pid, matching: _m, ...row }) => row),
    matching: found[0]?.matching ?? 0,
    nextPosition: more ? page[page.length - 1]!.pid : null,
  };
}

// ── Suppliers ───────────────────────────────────────────────────────────────

export interface SupplierRow {
  name: string;
  contact: string | null;
  lead_time_days: number;
  payment_terms: string | null;
  products: number;
  low_products: number;
}

export const SUPPLIERS_SQL = `
  SELECT s.name, s.contact, s.lead_time_days::int AS lead_time_days, s.payment_terms,
         count(p.id)::int AS products,
         count(p.id) FILTER (WHERE sl.on_hand <= p.reorder_point)::int AS low_products
    FROM public.supplier s
    LEFT JOIN public.product p ON p.org_id = s.org_id AND p.supplier_id = s.id AND p.active
    LEFT JOIN public.stock_level sl ON sl.org_id = p.org_id AND sl.product_id = p.id
   WHERE s.org_id = $1 AND s.active
   GROUP BY s.id, s.name, s.contact, s.lead_time_days, s.payment_terms
   ORDER BY s.name
   LIMIT 100`;

export const listSuppliers = (tx: Tx, orgId: string) => tx.rows<SupplierRow>(SUPPLIERS_SQL, [orgId]);

// ── Overview ────────────────────────────────────────────────────────────────

export interface Overview {
  products: number;
  low: number;
  out: number;
  stock_value: number;
  drafts: number;
  submitted: number;
  approved: number;
  open_order_value: number;
}

export const OVERVIEW_SQL = `
  SELECT (SELECT count(*) FROM public.product p WHERE p.org_id = $1 AND p.active)::int AS products,
         (SELECT count(*) FROM public.product p JOIN public.stock_level sl ON sl.org_id = p.org_id AND sl.product_id = p.id
           WHERE p.org_id = $1 AND p.active AND sl.on_hand > 0 AND sl.on_hand <= p.reorder_point)::int AS low,
         (SELECT count(*) FROM public.product p JOIN public.stock_level sl ON sl.org_id = p.org_id AND sl.product_id = p.id
           WHERE p.org_id = $1 AND p.active AND sl.on_hand <= 0)::int AS out,
         (SELECT COALESCE(sum(sl.on_hand * p.unit_cost), 0) FROM public.product p JOIN public.stock_level sl ON sl.org_id = p.org_id AND sl.product_id = p.id
           WHERE p.org_id = $1 AND p.active AND sl.on_hand > 0)::float8 AS stock_value,
         (SELECT count(*) FROM public.purchase_order WHERE org_id = $1 AND status = 'draft')::int AS drafts,
         (SELECT count(*) FROM public.purchase_order WHERE org_id = $1 AND status = 'submitted')::int AS submitted,
         (SELECT count(*) FROM public.purchase_order WHERE org_id = $1 AND status = 'approved')::int AS approved,
         (SELECT COALESCE(sum(l.quantity * l.unit_cost), 0) FROM public.purchase_order_line l JOIN public.purchase_order o ON o.org_id = l.org_id AND o.id = l.po_id
           WHERE l.org_id = $1 AND o.status IN ('submitted', 'approved'))::float8 AS open_order_value`;

export async function overview(tx: Tx, orgId: string): Promise<Overview> {
  const [row] = await tx.rows<Overview>(OVERVIEW_SQL, [orgId]);
  return row!;
}

// ── Stock movements ─────────────────────────────────────────────────────────

export interface MovementResult {
  sku: string;
  name: string;
  unit: string;
  reason: StockReason;
  quantity: number;
  on_hand_before: number;
  on_hand_after: number;
  reorder_point: number;
  low: boolean;
  duplicate: boolean;
}

export const MOVEMENT_SQL = {
  product: `SELECT p.id::text AS id, p.sku, p.name, p.unit, p.reorder_point FROM public.product p WHERE p.org_id = $1 AND upper(p.sku) = upper($2) AND p.active`,
  // A per-product lock for this transaction only: two scans of one item queue up.
  lock: `SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`,
  onHand: `SELECT on_hand FROM public.stock_level WHERE org_id = $1 AND product_id = $2::bigint`,
  existing: `SELECT quantity, reason FROM public.stock_movement WHERE org_id = $1 AND request_key = $2 AND product_id = $3::bigint`,
  insert: `INSERT INTO public.stock_movement (org_id, product_id, quantity, reason, note, request_key, user_id, po_id) VALUES ($1, $2::bigint, $3, $4, $5, $6, $7, $8::bigint)`,
} as const;

/** The ledger's own reason words ('adjustment' and 'count' go either way). */
const LEDGER_REASON: Record<StockReason, string> = { receipt: "receipt", return: "return", sale: "sale", adjustment_add: "adjustment", adjustment_remove: "adjustment", count: "count" };

export async function recordMovement(
  tx: Tx,
  ctx: { orgId: string; userId: string },
  input: { sku: string; quantity: number; reason: StockReason; note?: string; requestKey: string; poId?: string },
): Promise<MovementResult> {
  const [product] = await tx.rows<{ id: string; sku: string; name: string; unit: string; reorder_point: number }>(MOVEMENT_SQL.product, [ctx.orgId, input.sku]);
  if (!product) throw new InventoryRejected(`No product with SKU "${input.sku}" in your company. Use find_products to look up the right SKU.`);

  await tx.rows(MOVEMENT_SQL.lock, [ctx.orgId, product.id]);
  const [{ on_hand: before } = { on_hand: 0 }] = await tx.rows<{ on_hand: number }>(MOVEMENT_SQL.onHand, [ctx.orgId, product.id]);

  // A retry with the same request key records nothing twice.
  const [again] = await tx.rows<{ quantity: number; reason: string }>(MOVEMENT_SQL.existing, [ctx.orgId, input.requestKey, product.id]);
  if (again) {
    return { sku: product.sku, name: product.name, unit: product.unit, reason: input.reason, quantity: again.quantity, on_hand_before: before - again.quantity, on_hand_after: before, reorder_point: product.reorder_point, low: before <= product.reorder_point, duplicate: true };
  }

  let signed: number;
  if (input.reason === "receipt" || input.reason === "return" || input.reason === "adjustment_add") signed = input.quantity;
  else if (input.reason === "sale" || input.reason === "adjustment_remove") signed = -input.quantity;
  else signed = input.quantity - before; // count: the number on the shelf, so the ledger is moved by the difference
  if (signed === 0) throw new InventoryRejected(`${product.name} (${product.sku}) already shows ${before} ${product.unit}. Nothing to record.`);
  if (before + signed < 0) {
    throw new InventoryRejected(`Only ${before} ${product.unit} of ${product.name} (${product.sku}) in stock, so ${-signed} can't be taken out. Check the number, or use a stock count if the shelf differs from the records.`);
  }

  await tx.rows(MOVEMENT_SQL.insert, [ctx.orgId, product.id, signed, LEDGER_REASON[input.reason], input.note ?? null, input.requestKey, ctx.userId, input.poId ?? null]);
  const after = before + signed;
  return { sku: product.sku, name: product.name, unit: product.unit, reason: input.reason, quantity: signed, on_hand_before: before, on_hand_after: after, reorder_point: product.reorder_point, low: after <= product.reorder_point, duplicate: false };
}

// ── Purchase orders ─────────────────────────────────────────────────────────

export interface PoLine {
  sku: string;
  name: string;
  unit: string;
  quantity: number;
  unit_cost: number;
  received_quantity: number;
  line_total: number;
}

export interface PoDetail {
  ref: string;
  status: PoStatus;
  supplier: string;
  lead_time_days: number;
  notes: string | null;
  created_at: string;
  submitted_at: string | null;
  approved_at: string | null;
  received_at: string | null;
  cancelled_at: string | null;
  total: number;
  lines: PoLine[];
}

const ISO = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

export const PO_SQL = {
  head: `SELECT o.id::text AS id, o.ref, o.status, s.name AS supplier, s.lead_time_days::int AS lead_time_days, o.notes, o.created_by, o.approved_by,
                ${ISO("o.created_at")} AS created_at, ${ISO("o.submitted_at")} AS submitted_at, ${ISO("o.approved_at")} AS approved_at,
                ${ISO("o.received_at")} AS received_at, ${ISO("o.cancelled_at")} AS cancelled_at
           FROM public.purchase_order o JOIN public.supplier s ON s.org_id = o.org_id AND s.id = o.supplier_id
          WHERE o.org_id = $1 AND o.ref = $2`,
  lines: `SELECT p.sku, p.name, p.unit, l.quantity, l.unit_cost::float8 AS unit_cost, l.received_quantity, (l.quantity * l.unit_cost)::float8 AS line_total, p.id::text AS product_id
            FROM public.purchase_order_line l JOIN public.product p ON p.org_id = l.org_id AND p.id = l.product_id
           WHERE l.org_id = $1 AND l.po_id = $2::bigint ORDER BY p.name`,
  products: `SELECT p.id::text AS id, p.sku, p.name, p.unit, p.unit_cost::float8 AS unit_cost, p.supplier_id::text AS supplier_id, s.name AS supplier
               FROM public.product p JOIN public.supplier s ON s.org_id = p.org_id AND s.id = p.supplier_id
              WHERE p.org_id = $1 AND p.active AND upper(p.sku) = ANY($2::text[])`,
  insertOrder: `INSERT INTO public.purchase_order (org_id, supplier_id, status, notes, created_by) VALUES ($1, $2::bigint, 'draft', $3, $4) RETURNING id::text AS id, ref`,
  insertLine: `INSERT INTO public.purchase_order_line (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, $2::bigint, $3::bigint, $4, $5)`,
  submit: `UPDATE public.purchase_order SET status = 'submitted', submitted_at = now() WHERE org_id = $1 AND ref = $2 AND status = 'draft' RETURNING id`,
  approve: `UPDATE public.purchase_order SET status = 'approved', approved_by = $3, approved_at = now() WHERE org_id = $1 AND ref = $2 AND status = 'submitted' RETURNING id`,
  cancel: `UPDATE public.purchase_order SET status = 'cancelled', cancelled_at = now() WHERE org_id = $1 AND ref = $2 AND status IN ('draft', 'submitted', 'approved') RETURNING id`,
  receiveLine: `UPDATE public.purchase_order_line SET received_quantity = received_quantity + $3 WHERE org_id = $1 AND id = $2::bigint`,
  lineIds: `SELECT l.id::text AS id, l.product_id::text AS product_id, p.sku, p.name, p.unit, l.quantity, l.received_quantity
              FROM public.purchase_order_line l JOIN public.product p ON p.org_id = l.org_id AND p.id = l.product_id
             WHERE l.org_id = $1 AND l.po_id = $2::bigint`,
  markReceived: `UPDATE public.purchase_order SET status = 'received', received_at = now() WHERE org_id = $1 AND id = $2::bigint AND status = 'approved'`,
  list: `WITH base AS (
           SELECT o.id AS oid, o.ref, o.status, s.name AS supplier, ${ISO("o.created_at")} AS created_at,
                  (SELECT count(*) FROM public.purchase_order_line l WHERE l.org_id = o.org_id AND l.po_id = o.id)::int AS lines,
                  (SELECT COALESCE(sum(l.quantity * l.unit_cost), 0) FROM public.purchase_order_line l WHERE l.org_id = o.org_id AND l.po_id = o.id)::float8 AS total
             FROM public.purchase_order o JOIN public.supplier s ON s.org_id = o.org_id AND s.id = o.supplier_id
            WHERE o.org_id = $1 AND ($2::text IS NULL OR o.status = $2) AND ($3::text IS NULL OR s.name ILIKE '%' || $3 || '%' ESCAPE '\\')
         )
         SELECT ref, status, supplier, created_at, lines, total, oid::text AS oid, (SELECT count(*) FROM base)::int AS matching
           FROM base WHERE ($4::bigint IS NULL OR oid < $4::bigint) ORDER BY oid DESC LIMIT $5`,
  settings: `SELECT approval_limit::float8 AS approval_limit FROM public.company_settings WHERE org_id = $1`,
} as const;

/** "po-42", " PO-00042 " and "00042" all name the same order; anything else isn't a reference. */
export function normalizeRef(text: string): string | null {
  const m = /^\s*(?:po-?)?0*(\d{1,12})\s*$/i.exec(text);
  return m ? `PO-${m[1]!.padStart(5, "0")}` : null;
}

const notFound = (ref: string) => new InventoryRejected(`No purchase order ${ref} in your company. Check the reference, or use list_purchase_orders to find it.`);

interface PoHead {
  id: string;
  ref: string;
  status: PoStatus;
  supplier: string;
  lead_time_days: number;
  notes: string | null;
  created_by: string;
  approved_by: string | null;
  created_at: string;
  submitted_at: string | null;
  approved_at: string | null;
  received_at: string | null;
  cancelled_at: string | null;
}

/** One purchase order with its lines and total, plus who made it (an id, for the caller's checks; never shown). */
export async function getPurchaseOrder(tx: Tx, orgId: string, ref: string): Promise<(PoDetail & { id: string; created_by: string }) | null> {
  const [head] = await tx.rows<PoHead>(PO_SQL.head, [orgId, ref]);
  if (!head) return null;
  const lines = await tx.rows<PoLine & { product_id: string }>(PO_SQL.lines, [orgId, head.id]);
  const { id, created_by, approved_by: _approver, ...rest } = head;
  return { ...rest, id, created_by, lines: lines.map(({ product_id: _p, ...l }) => l), total: lines.reduce((sum, l) => sum + l.line_total, 0) };
}

export const toDetail = ({ id: _id, created_by: _by, ...detail }: PoDetail & { id: string; created_by: string }): PoDetail => detail;

export interface PoLineInput {
  sku: string;
  quantity: number;
}

export async function createPurchaseOrder(tx: Tx, ctx: { orgId: string; userId: string }, input: { lines: PoLineInput[]; notes?: string }): Promise<PoDetail> {
  const skus = input.lines.map((l) => l.sku.toUpperCase());
  if (new Set(skus).size !== skus.length) throw new InventoryRejected("The same SKU appears twice. Put each product on one line, with the total quantity.");
  const products = await tx.rows<{ id: string; sku: string; name: string; unit_cost: number; supplier_id: string; supplier: string }>(PO_SQL.products, [ctx.orgId, skus]);
  const missing = skus.filter((s) => !products.some((p) => p.sku.toUpperCase() === s));
  if (missing.length) throw new InventoryRejected(`No product in your company with SKU ${missing.map((s) => `"${s}"`).join(", ")}. Use find_products to look up the right SKUs.`);
  const suppliers = [...new Set(products.map((p) => p.supplier))];
  if (suppliers.length > 1) {
    throw new InventoryRejected(`These products come from different suppliers (${suppliers.join(", ")}). A purchase order goes to one supplier: make one order for each.`);
  }
  const [created] = await tx.rows<{ id: string; ref: string }>(PO_SQL.insertOrder, [ctx.orgId, products[0]!.supplier_id, input.notes ?? null, ctx.userId]);
  for (const line of input.lines) {
    const p = products.find((x) => x.sku.toUpperCase() === line.sku.toUpperCase())!;
    await tx.rows(PO_SQL.insertLine, [ctx.orgId, created!.id, p.id, line.quantity, p.unit_cost]);
  }
  return toDetail((await getPurchaseOrder(tx, ctx.orgId, created!.ref))!);
}

/** Why a status change didn't happen, in words for the model. */
function wrongState(po: PoDetail, wanted: string): InventoryRejected {
  return new InventoryRejected(`${po.ref} is ${po.status}, so it can't be ${wanted}. ${NEXT_STEP[po.status]}`);
}
const NEXT_STEP: Record<PoStatus, string> = {
  draft: "A draft must be submitted first (submit_purchase_order).",
  submitted: "It is waiting for approval (approve_purchase_order).",
  approved: "It is approved and waiting for the delivery (receive_delivery).",
  received: "It is finished.",
  cancelled: "It was cancelled and can't be changed.",
};

async function approvalLimit(tx: Tx, orgId: string): Promise<number> {
  const [settings] = await tx.rows<{ approval_limit: number }>(PO_SQL.settings, [orgId]);
  return settings?.approval_limit ?? 0;
}

/**
 * Managers place orders. Under the company's approval limit, submitting is
 * enough and the order is approved in the same transaction. At or above the
 * limit (or when no limit is set) it waits for a different manager.
 */
export async function submitPurchaseOrder(tx: Tx, ctx: { orgId: string; userId: string; role: Role }, ref: string): Promise<PoDetail> {
  if (ctx.role !== "admin") throw new InventoryRejected("Forbidden: only a manager places purchase orders. Staff can say what is low; they cannot submit an order.");
  const po = await getPurchaseOrder(tx, ctx.orgId, ref);
  if (!po) throw notFound(ref);
  if (po.status !== "draft") throw wrongState(po, "submitted");
  const done = await tx.rows(PO_SQL.submit, [ctx.orgId, ref]);
  if (!done.length) throw wrongState((await getPurchaseOrder(tx, ctx.orgId, ref))!, "submitted");
  const submitted = (await getPurchaseOrder(tx, ctx.orgId, ref))!;
  const limit = await approvalLimit(tx, ctx.orgId);
  if (limit > 0 && submitted.total < limit) {
    await tx.rows(PO_SQL.approve, [ctx.orgId, ref, ctx.userId]);
  }
  return toDetail((await getPurchaseOrder(tx, ctx.orgId, ref))!);
}

/**
 * A different manager approves an order that is waiting (at or above the
 * approval limit). The person who raised it cannot approve it. An order under
 * the limit was approved when it was submitted, so this is refused.
 */
export async function approvePurchaseOrder(tx: Tx, ctx: { orgId: string; userId: string; role: Role }, ref: string): Promise<PoDetail> {
  if (ctx.role !== "admin") throw new InventoryRejected("Forbidden: only a manager can approve a purchase order. Ask a manager in your company.");
  const po = await getPurchaseOrder(tx, ctx.orgId, ref);
  if (!po) throw notFound(ref);
  if (po.status !== "submitted") throw wrongState(po, "approved");
  const limit = await approvalLimit(tx, ctx.orgId);
  if (limit > 0 && po.total < limit) {
    throw new InventoryRejected(`${ref} is under the approval limit of ${limit.toLocaleString("en-US")}, so submitting it approves it. It should not be waiting.`);
  }
  if (po.created_by === ctx.userId) {
    throw new InventoryRejected(`Forbidden: you raised ${ref}. A different manager has to approve it, because its total is at or above the approval limit.`);
  }
  const done = await tx.rows(PO_SQL.approve, [ctx.orgId, ref, ctx.userId]);
  if (!done.length) throw wrongState((await getPurchaseOrder(tx, ctx.orgId, ref))!, "approved");
  return toDetail((await getPurchaseOrder(tx, ctx.orgId, ref))!);
}

export async function cancelPurchaseOrder(tx: Tx, ctx: { orgId: string }, ref: string): Promise<PoDetail> {
  const po = await getPurchaseOrder(tx, ctx.orgId, ref);
  if (!po) throw notFound(ref);
  if (po.status === "received" || po.status === "cancelled") throw wrongState(po, "cancelled");
  const done = await tx.rows(PO_SQL.cancel, [ctx.orgId, ref]);
  if (!done.length) throw wrongState((await getPurchaseOrder(tx, ctx.orgId, ref))!, "cancelled");
  return toDetail((await getPurchaseOrder(tx, ctx.orgId, ref))!);
}

export interface Receipt {
  order: PoDetail;
  received: Array<{ sku: string; name: string; quantity: number; on_hand_after: number }>;
  complete: boolean;
}

/**
 * Records a delivery against an approved order: each line adds to the stock
 * ledger as a receipt, and the order becomes "received" once every line is
 * complete. Without `lines`, everything still outstanding arrives. Taking more
 * than is outstanding on a line is refused.
 */
export async function receiveDelivery(tx: Tx, ctx: { orgId: string; userId: string }, ref: string, only?: PoLineInput[]): Promise<Receipt> {
  const po = await getPurchaseOrder(tx, ctx.orgId, ref);
  if (!po) throw notFound(ref);
  if (po.status !== "approved") throw wrongState(po, "received");
  const lines = await tx.rows<{ id: string; product_id: string; sku: string; name: string; unit: string; quantity: number; received_quantity: number }>(PO_SQL.lineIds, [ctx.orgId, po.id]);
  const wanted = (only ?? lines.map((l) => ({ sku: l.sku, quantity: l.quantity - l.received_quantity }))).filter((w) => w.quantity > 0);
  if (!wanted.length) throw new InventoryRejected(`Nothing is outstanding on ${ref}.`);
  const received: Receipt["received"] = [];
  for (const w of wanted) {
    const line = lines.find((l) => l.sku.toUpperCase() === w.sku.toUpperCase());
    if (!line) throw new InventoryRejected(`${ref} has no line for SKU "${w.sku}". Its lines are: ${lines.map((l) => l.sku).join(", ")}.`);
    const outstanding = line.quantity - line.received_quantity;
    if (w.quantity > outstanding) throw new InventoryRejected(`${ref} still expects ${outstanding} of ${line.name} (${line.sku}), so ${w.quantity} can't be received.`);
    await tx.rows(PO_SQL.receiveLine, [ctx.orgId, line.id, w.quantity]);
    const moved = await recordMovement(tx, ctx, { sku: line.sku, quantity: w.quantity, reason: "receipt", note: `Delivery against ${ref}`, requestKey: `po:${ref}:${line.sku}:${line.received_quantity}:${w.quantity}`, poId: po.id });
    received.push({ sku: line.sku, name: line.name, quantity: w.quantity, on_hand_after: moved.on_hand_after });
  }
  const after = await tx.rows<{ quantity: number; received_quantity: number }>(PO_SQL.lineIds, [ctx.orgId, po.id]);
  const complete = after.every((l) => l.received_quantity >= l.quantity);
  if (complete) await tx.rows(PO_SQL.markReceived, [ctx.orgId, po.id]);
  return { order: toDetail((await getPurchaseOrder(tx, ctx.orgId, ref))!), received, complete };
}

export interface PoListRow {
  ref: string;
  status: PoStatus;
  supplier: string;
  created_at: string;
  lines: number;
  total: number;
}

export interface PoPage {
  rows: PoListRow[];
  matching: number;
  nextPosition: string | null;
}

export async function listPurchaseOrders(tx: Tx, orgId: string, filter: { status?: PoStatus; supplier?: string }, limit: number, beforeId: string | null): Promise<PoPage> {
  const found = await tx.rows<PoListRow & { oid: string; matching: number }>(PO_SQL.list, [orgId, filter.status ?? null, filter.supplier ? likeEscape(filter.supplier) : null, beforeId, limit + 1]);
  const more = found.length > limit;
  const page = found.slice(0, limit);
  return { rows: page.map(({ oid: _o, matching: _m, ...row }) => row), matching: found[0]?.matching ?? 0, nextPosition: more ? page[page.length - 1]!.oid : null };
}
