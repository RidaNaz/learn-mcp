/**
 * Background order imports (step 12): the CSV format, the queue message, and
 * every SQL statement the producer, the consumers and get_import_status run.
 *
 * Same rules as orders.ts: fixed SQL, values as $n parameters, `org_id = $1`
 * in every statement (the company from the verified token or the message's
 * tenant envelope, never from the CSV), and every call runs on a `Tx` from
 * forTenant(), so row-level security applies as well. Migration 0015 holds
 * the tables.
 */
import { z } from "zod";
import type { Tx } from "./db";
import { ORDER_SQL } from "./orders";
import type { TenantEnvelope } from "./tenant";
import type { PlanKey } from "./billing";

/** CSV text larger than this is refused: it travels through the model's context. */
export const MAX_CSV_CHARS = 200_000;
/** Rows after the header (migration 0015 checks this too). */
export const MAX_IMPORT_ROWS = 2_000;
/** Rows per queue message: one consumer transaction each. */
export const ROWS_PER_MESSAGE = 50;
/** The columns, in any order. */
export const IMPORT_COLUMNS = ["ordered_at", "customer", "product", "quantity"] as const;
/** Imported orders may go back this far (years of history, unlike create_order's 3 years). */
export const OLDEST_IMPORT_DATE = "2000-01-01";
const MAX_QUANTITY = 10_000;
/** Longest field kept from the CSV. */
const MAX_FIELD_CHARS = 300;

// ── The CSV ─────────────────────────────────────────────────────────────────

/** Why a CSV was refused before anything was queued. */
export class ImportRejected extends Error {}

/**
 * RFC 4180 CSV: commas, double-quoted fields ("" is a quote inside one), CRLF
 * or LF line ends. Blank lines are skipped. A tiny parser rather than a
 * dependency: the format is small and this file is read by learners.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const endRow = () => {
    row.push(field);
    if (row.length > 1 || row[0]!.trim() !== "") rows.push(row);
    row = [];
    field = "";
  };
  while (i < text.length) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === "") { quoted = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r" && text[i + 1] === "\n") { endRow(); i += 2; continue; }
    if (c === "\n" || c === "\r") { endRow(); i++; continue; }
    field += c; i++;
  }
  if (quoted) throw new ImportRejected("The CSV has a quoted field that never closes (a \" with no matching \"). Fix the file and try again. Nothing was imported.");
  if (field !== "" || row.length) endRow();
  return rows;
}

export interface ParsedImport {
  /** Each data row's fields in IMPORT_COLUMNS order; row_no = index + 1. */
  rows: string[][];
}

/**
 * Checks the header and the size, and puts every row's fields in the standard
 * column order. Row VALUES are checked later, by the consumer, so one bad row
 * is reported on its own instead of refusing the whole file.
 */
export function prepareImport(csv: string): ParsedImport {
  if (csv.length > MAX_CSV_CHARS) {
    throw new ImportRejected(`The CSV is ${csv.length.toLocaleString("en")} characters; the limit is ${MAX_CSV_CHARS.toLocaleString("en")} (about ${MAX_IMPORT_ROWS.toLocaleString("en")} rows). Split it into smaller files and import each one. Nothing was imported.`);
  }
  const [header, ...data] = parseCsv(csv.replace(/^﻿/, ""));
  if (!header) throw new ImportRejected(`The CSV is empty. It needs a header row (${IMPORT_COLUMNS.join(",")}) and at least one order row. Nothing was imported.`);
  const names = header.map((h) => h.trim().toLowerCase());
  const missing = IMPORT_COLUMNS.filter((c) => !names.includes(c));
  const extra = names.filter((n) => !(IMPORT_COLUMNS as readonly string[]).includes(n));
  const repeated = names.filter((n, i) => names.indexOf(n) !== i);
  if (missing.length || extra.length || repeated.length) {
    throw new ImportRejected(
      `The CSV header must have exactly these columns, in any order: ${IMPORT_COLUMNS.join(", ")}. ` +
        [missing.length ? `Missing: ${missing.join(", ")}.` : "", extra.length ? `Not allowed: ${extra.join(", ")}.` : "", repeated.length ? `Repeated: ${repeated.join(", ")}.` : ""].filter(Boolean).join(" ") +
        " Nothing was imported.",
    );
  }
  if (data.length === 0) throw new ImportRejected("The CSV has a header but no order rows. Nothing was imported.");
  if (data.length > MAX_IMPORT_ROWS) {
    throw new ImportRejected(`The CSV has ${data.length.toLocaleString("en")} rows; one import takes at most ${MAX_IMPORT_ROWS.toLocaleString("en")}. Split it into smaller files. Nothing was imported.`);
  }
  const order = IMPORT_COLUMNS.map((c) => names.indexOf(c));
  // A row with the wrong number of fields travels as a marker only, so the
  // consumer reports it as a failed row. Fields are cut to MAX_FIELD_CHARS to
  // keep every message small (no real name is that long; it then fails lookup).
  return { rows: data.map((r) => (r.length === header.length ? order.map((i) => r[i]!.trim().slice(0, MAX_FIELD_CHARS)) : [WRONG_WIDTH])) };
}

/** Marks a row whose field count didn't match the header. Can't appear in real CSV text. */
const WRONG_WIDTH = "\u0000wrong-width";

// ── The queue message ───────────────────────────────────────────────────────

/**
 * One message = up to 50 rows of one import. The tenant envelope comes from the
 * verified token of the call that started the import (tenantEnvelope()), never
 * from the CSV, and the consumer re-checks it before it writes anything.
 */
export const importMessage = z
  .object({
    kind: z.literal("order-import"),
    envelope: z.object({ orgId: z.string().min(1).max(64), userId: z.string().min(1).max(64), requestId: z.string().min(1).max(128) }).strict(),
    importId: z.uuid(),
    planAtStart: z.enum(["free", "pro", "team"]),
    /** row_no of rows[0]. */
    firstRow: z.number().int().min(1).max(MAX_IMPORT_ROWS),
    rows: z.array(z.array(z.string().max(MAX_FIELD_CHARS)).min(1).max(IMPORT_COLUMNS.length)).min(1).max(ROWS_PER_MESSAGE),
  })
  .strict();
export type ImportMessage = z.infer<typeof importMessage>;

export function importMessages(envelope: TenantEnvelope, importId: string, rows: string[][], planAtStart: PlanKey = "free"): ImportMessage[] {
  const messages: ImportMessage[] = [];
  for (let start = 0; start < rows.length; start += ROWS_PER_MESSAGE) {
    messages.push({ kind: "order-import", envelope, importId, planAtStart, firstRow: start + 1, rows: rows.slice(start, start + ROWS_PER_MESSAGE) });
  }
  return messages;
}

/** The row numbers a message covers, for the dead-letter consumer. */
export const messageRows = (m: Pick<ImportMessage, "firstRow" | "rows">) => ({ from: m.firstRow, to: m.firstRow + m.rows.length - 1 });

// ── SQL ─────────────────────────────────────────────────────────────────────

export const IMPORT_SQL = {
  create: `
    INSERT INTO imports (org_id, import_id, started_by, total_rows)
    VALUES ($1, $2::uuid, $3, $4)`,
  /** The import, only if it is this company's. */
  one: `
    SELECT import_id::text AS import_id, started_by, total_rows, status, status_reason, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
      FROM imports WHERE org_id = $1 AND import_id = $2::uuid`,
  /** A user's latest imports in this company. $3 = how many. */
  latest: `
    SELECT import_id::text AS import_id FROM imports
     WHERE org_id = $1 AND started_by = $2 ORDER BY created_at DESC LIMIT $3`,
  setStatus: `
    UPDATE imports SET status = $3, status_reason = $4
     WHERE org_id = $1 AND import_id = $2::uuid AND status = 'running'`,
  /** Rows of this import already recorded between $3 and $4. */
  recorded: `
    SELECT row_no FROM import_rows
     WHERE org_id = $1 AND import_id = $2::uuid AND row_no BETWEEN $3 AND $4`,
  /** The customers a batch names, by exact name or email ignoring case. $2 = lower-case texts. */
  customers: `
    SELECT customer_id::text AS customer_id, lower(name) AS name_key, lower(email) AS email_key
      FROM customers
     WHERE org_id = $1 AND (lower(name) = ANY($2::text[]) OR lower(email) = ANY($2::text[]))`,
  /**
   * All of a message's new orders in ONE statement (one round trip, not one
   * per row). A row that is somehow already an order is skipped by the unique
   * index and is simply missing from RETURNING.
   */
  insertOrders: `
    INSERT INTO orders (org_id, order_ref, customer_id, ordered_at, import_id, import_row)
    SELECT $1, x.order_ref, x.customer_id, x.ordered_at, $2::uuid, x.import_row
      FROM unnest($3::text[], $4::bigint[], $5::date[], $6::int[]) AS x(order_ref, customer_id, ordered_at, import_row)
    ON CONFLICT (org_id, import_id, import_row) WHERE import_id IS NOT NULL DO NOTHING
    RETURNING order_id::text AS order_id, import_row, order_ref`,
  /** One line per new order, unit_price copied from today's list price inside the database. */
  insertItems: `
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
    SELECT $1, x.order_id, 1, p.product_id, x.quantity, p.list_price
      FROM unnest($2::bigint[], $3::bigint[], $4::int[]) AS x(order_id, product_id, quantity)
      JOIN products p ON p.org_id = $1 AND p.product_id = x.product_id`,
  /** Every processed row's outcome, in one statement. */
  recordRows: `
    INSERT INTO import_rows (org_id, import_id, row_no, outcome, reason, order_ref)
    SELECT $1, $2::uuid, x.row_no, x.outcome, x.reason, x.order_ref
      FROM unnest($3::int[], $4::text[], $5::text[], $6::text[]) AS x(row_no, outcome, reason, order_ref)
    ON CONFLICT (org_id, import_id, row_no) DO NOTHING`,
  /** The dead-letter consumer: every row $3..$4 not yet recorded becomes failed. */
  failRange: `
    INSERT INTO import_rows (org_id, import_id, row_no, outcome, reason)
    SELECT $1, $2::uuid, n, 'failed', $5 FROM generate_series($3::int, $4::int) AS n
    ON CONFLICT (org_id, import_id, row_no) DO NOTHING`,
  counts: `
    SELECT count(*) FILTER (WHERE outcome = 'imported')::int AS imported,
           count(*) FILTER (WHERE outcome = 'failed')::int AS failed
      FROM import_rows WHERE org_id = $1 AND import_id = $2::uuid`,
  /** The first failed rows, in row order. $3 = how many. */
  failures: `
    SELECT row_no, reason FROM import_rows
     WHERE org_id = $1 AND import_id = $2::uuid AND outcome = 'failed'
     ORDER BY row_no LIMIT $3`,
  /** Failed rows counted by reason, most common first (reasons are short and fixed). */
  failureReasons: `
    SELECT reason, count(*)::int AS rows FROM import_rows
     WHERE org_id = $1 AND import_id = $2::uuid AND outcome = 'failed'
     GROUP BY reason ORDER BY count(*) DESC, reason LIMIT 5`,
} as const;

export async function createImport(tx: Tx, orgId: string, importId: string, startedBy: string, totalRows: number): Promise<void> {
  await tx.rows(IMPORT_SQL.create, [orgId, importId, startedBy, totalRows]);
}

export interface ImportRecord {
  import_id: string;
  started_by: string;
  total_rows: number;
  status: "running" | "refused" | "failed";
  status_reason: string | null;
  created_at: string;
}

export async function findImport(tx: Tx, orgId: string, importId: string): Promise<ImportRecord | null> {
  const [row] = await tx.rows<ImportRecord>(IMPORT_SQL.one, [orgId, importId]);
  return row ?? null;
}

/** Stops an import that is still running; rows already written stay. */
export async function stopImport(tx: Tx, orgId: string, importId: string, status: "refused" | "failed", reason: string): Promise<void> {
  await tx.rows(IMPORT_SQL.setStatus, [orgId, importId, status, reason.slice(0, 300)]);
}

// ── The consumer's work for one message ─────────────────────────────────────

/** A row's values, checked, or the reason it can't be imported. */
type CheckedRow = { ok: true; orderedAt: string; customer: string; product: string; quantity: number } | { ok: false; reason: string };

function checkRow(fields: string[], today: string): CheckedRow {
  if (fields.length !== IMPORT_COLUMNS.length) return { ok: false, reason: `Wrong number of fields: each row needs exactly ${IMPORT_COLUMNS.length} (${IMPORT_COLUMNS.join(", ")}).` };
  const [orderedAt, customer, product, quantityText] = fields as [string, string, string, string];
  // Date.parse gives NaN for "2026-13-40"; "2026-02-30" parses but rolls over, so compare it back.
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(orderedAt) ? Date.parse(`${orderedAt}T00:00:00Z`) : NaN;
  if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== orderedAt) {
    return { ok: false, reason: "ordered_at is not a real date in YYYY-MM-DD form." };
  }
  if (orderedAt > today) return { ok: false, reason: "ordered_at is in the future." };
  if (orderedAt < OLDEST_IMPORT_DATE) return { ok: false, reason: `ordered_at is before ${OLDEST_IMPORT_DATE}.` };
  if (!customer) return { ok: false, reason: "customer is empty." };
  if (!product) return { ok: false, reason: "product is empty." };
  if (!/^\d+$/.test(quantityText) || Number(quantityText) < 1 || Number(quantityText) > MAX_QUANTITY) {
    return { ok: false, reason: `quantity must be a whole number from 1 to ${MAX_QUANTITY.toLocaleString("en")}.` };
  }
  return { ok: true, orderedAt, customer, product, quantity: Number(quantityText) };
}

export interface BatchResult {
  imported: number;
  failed: number;
  /** Rows skipped because an earlier delivery of this message already recorded them. */
  skipped: number;
}

/**
 * Writes one message's rows, inside the caller's forTenant() transaction for
 * the envelope's company (the consumer has already re-checked the envelope and
 * the import). All or nothing: if anything throws, the transaction rolls back
 * and the message is retried, and the retry starts from the same state.
 *
 * Idempotent: it takes the company's order lock FIRST, then skips every row
 * already in import_rows, so a duplicate delivery (even one running at the
 * same moment) writes nothing new.
 */
export async function importRows(tx: Tx, orgId: string, message: ImportMessage, today = new Date().toISOString().slice(0, 10)): Promise<BatchResult> {
  const { importId } = message;
  const range = messageRows(message);
  await tx.rows(ORDER_SQL.lock, [orgId]);
  const done = new Set((await tx.rows<{ row_no: number }>(IMPORT_SQL.recorded, [orgId, importId, range.from, range.to])).map((r) => r.row_no));

  const todo = message.rows.map((fields, i) => ({ rowNo: message.firstRow + i, row: checkRow(fields, today) })).filter((r) => !done.has(r.rowNo));
  const valid = todo.filter((r): r is { rowNo: number; row: Extract<CheckedRow, { ok: true }> } => r.row.ok);

  // Look up every customer and product the batch names in two queries.
  const customerTexts = [...new Set(valid.map((r) => r.row.customer.toLowerCase()))];
  const productKeys = [...new Set(valid.map((r) => r.row.product.toLowerCase()))];
  const customerRows = customerTexts.length ? await tx.rows<{ customer_id: string; name_key: string; email_key: string }>(IMPORT_SQL.customers, [orgId, customerTexts]) : [];
  const products = productKeys.length ? await tx.rows<{ product_id: string; key: string }>(ORDER_SQL.products, [orgId, productKeys]) : [];
  const productByKey = new Map(products.map((p) => [p.key, p.product_id]));
  const customerFor = (text: string): { id: string } | { reason: string } => {
    const key = text.toLowerCase();
    const matches = customerRows.filter((c) => c.name_key === key || c.email_key === key);
    if (matches.length === 1) return { id: matches[0]!.customer_id };
    return { reason: matches.length === 0 ? "No customer with this exact name or email in your company." : "More than one customer has this name; use the customer's email." };
  };

  // Sort every row into a new order or a failure, without touching the database.
  const result: BatchResult = { imported: 0, failed: 0, skipped: message.rows.length - todo.length };
  const failures: Array<{ rowNo: number; reason: string }> = [];
  const toInsert: Array<{ rowNo: number; customerId: string; productId: string; orderedAt: string; quantity: number }> = [];
  for (const { rowNo, row } of todo) {
    if (!row.ok) { failures.push({ rowNo, reason: row.reason }); continue; }
    const customer = customerFor(row.customer);
    const productId = productByKey.get(row.product.toLowerCase());
    if ("reason" in customer) failures.push({ rowNo, reason: customer.reason });
    else if (!productId) failures.push({ rowNo, reason: "No product with this exact name in your company's catalog." });
    else toInsert.push({ rowNo, customerId: customer.id, productId, orderedAt: row.orderedAt, quantity: row.quantity });
  }

  // Order numbers continue from the company's highest, under the lock taken above.
  const imported: Array<{ rowNo: number; orderRef: string }> = [];
  if (toInsert.length) {
    const [{ order_ref: first } = { order_ref: "SO-1001" }] = await tx.rows<{ order_ref: string }>(ORDER_SQL.nextRef, [orgId]);
    const start = Number(first.slice(3));
    const refs = toInsert.map((_, i) => `SO-${start + i}`);
    const inserted = await tx.rows<{ order_id: string; import_row: number; order_ref: string }>(IMPORT_SQL.insertOrders, [
      orgId, importId, refs, toInsert.map((r) => r.customerId), toInsert.map((r) => r.orderedAt), toInsert.map((r) => r.rowNo),
    ]);
    const byRow = new Map(toInsert.map((r) => [r.rowNo, r]));
    await tx.rows(IMPORT_SQL.insertItems, [orgId, inserted.map((o) => o.order_id), inserted.map((o) => byRow.get(o.import_row)!.productId), inserted.map((o) => byRow.get(o.import_row)!.quantity)]);
    for (const o of inserted) imported.push({ rowNo: o.import_row, orderRef: o.order_ref });
    // Rows the unique index skipped are already orders: don't count them twice.
    result.skipped += toInsert.length - inserted.length;
  }

  const outcomes = [
    ...imported.map((r) => ({ rowNo: r.rowNo, outcome: "imported", reason: null as string | null, orderRef: r.orderRef as string | null })),
    ...failures.map((r) => ({ rowNo: r.rowNo, outcome: "failed", reason: r.reason as string | null, orderRef: null as string | null })),
  ];
  if (outcomes.length) {
    await tx.rows(IMPORT_SQL.recordRows, [orgId, importId, outcomes.map((o) => o.rowNo), outcomes.map((o) => o.outcome), outcomes.map((o) => o.reason), outcomes.map((o) => o.orderRef)]);
  }
  result.imported = imported.length;
  result.failed = failures.length;
  return result;
}

/** The dead-letter consumer: rows of a message that ran out of retries become failed. */
export async function failMessageRows(tx: Tx, orgId: string, message: ImportMessage, reason: string): Promise<void> {
  const range = messageRows(message);
  await tx.rows(IMPORT_SQL.failRange, [orgId, message.importId, range.from, range.to, reason]);
}

// ── get_import_status ───────────────────────────────────────────────────────

/** At most this many failed rows are listed one by one; the rest are counted by reason. */
export const FAILURES_SHOWN = 10;

export interface ImportStatus {
  import_id: string;
  created_at: string;
  state: "running" | "finished" | "refused" | "failed";
  /** Why an import was refused or failed, if it was. */
  reason: string | null;
  total_rows: number;
  imported: number;
  failed: number;
  /** Rows not processed yet (or, for a refused import, never to be processed). */
  pending: number;
  failures: Array<{ row: number; reason: string }>;
  failure_reasons: Array<{ reason: string; rows: number }>;
}

export async function importStatus(tx: Tx, orgId: string, record: ImportRecord): Promise<ImportStatus> {
  const [counts = { imported: 0, failed: 0 }] = await tx.rows<{ imported: number; failed: number }>(IMPORT_SQL.counts, [orgId, record.import_id]);
  const failures = await tx.rows<{ row_no: number; reason: string }>(IMPORT_SQL.failures, [orgId, record.import_id, FAILURES_SHOWN]);
  const reasons = counts.failed > FAILURES_SHOWN ? await tx.rows<{ reason: string; rows: number }>(IMPORT_SQL.failureReasons, [orgId, record.import_id]) : [];
  const pending = Math.max(0, record.total_rows - counts.imported - counts.failed);
  return {
    import_id: record.import_id,
    created_at: record.created_at,
    state: record.status !== "running" ? record.status : pending === 0 ? "finished" : "running",
    reason: record.status_reason,
    total_rows: record.total_rows,
    imported: counts.imported,
    failed: counts.failed,
    pending,
    failures: failures.map((f) => ({ row: f.row_no, reason: f.reason })),
    failure_reasons: reasons,
  };
}

/** The user's latest imports in this company, newest first. */
export async function latestImports(tx: Tx, orgId: string, userId: string, limit: number): Promise<ImportRecord[]> {
  const ids = await tx.rows<{ import_id: string }>(IMPORT_SQL.latest, [orgId, userId, limit]);
  const records: ImportRecord[] = [];
  for (const { import_id } of ids) {
    const r = await findImport(tx, orgId, import_id);
    if (r) records.push(r);
  }
  return records;
}
