/**
 * The transactional outbox (step 15, migration 0018): where events are born.
 *
 * recordOrderEvents() runs INSIDE createOrder's transaction, right after the
 * order is saved, so the order and its events commit together or not at all.
 * Nothing here talks to a queue or a client: publishing happens after the
 * commit (event-queue.ts), and a cron relay re-sends anything the first send
 * missed. So:
 *  - a rolled-back order sends no event (its outbox rows roll back with it);
 *  - a failed send after the commit loses nothing (the row stays unpublished);
 *  - a slow client never holds up create_order (delivery is on a queue).
 *
 * Every function takes a Tx, which only forTenant() makes, so every read and
 * write here is scoped to one company by row-level security as well as by the
 * `org_id = $1` in each query.
 */
import type { Tx } from "./db";
import type { OrderDetail } from "./orders";
import type { Currency } from "./settings";
import { ORDER_CREATED, THRESHOLD_REACHED, orderCreatedPayload, thresholdPayload, type EventName, type EventOccurrence } from "./events";

/** The most events one poll, one list_recent_events call or one relay pass returns. */
export const MAX_EVENTS_PER_READ = 50;

/** Who caused the events: the verified user and the request, for the logs. Never sent to subscribers. */
export interface EventCause {
  userId: string;
  requestId: string;
}

/** An event just written, for the publisher. */
export interface RecordedEvent {
  eventId: string;
  name: EventName;
}

export const OUTBOX_SQL = {
  // The company's currency and monthly target, read in the order's own transaction.
  settings: `SELECT currency, monthly_sales_target::float8 AS monthly_sales_target FROM company_settings WHERE org_id = $1`,
  // The month's sales so far, including the order just saved (same transaction).
  monthTotal: `
    SELECT coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1 AND o.ordered_at >= $2::date AND o.ordered_at < ($2::date + interval '1 month')`,
  insert: `
    INSERT INTO event_outbox (org_id, name, data, dedupe_key, caused_by, request_id)
    VALUES ($1, $2, $3::jsonb, $4, $5, $6)
    ON CONFLICT (org_id, name, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING event_id::text AS event_id`,
  // The newest committed position. Under the company's order lock a lower seq
  // can never commit after a higher one, so nothing at or below it is still coming.
  maxSeq: `SELECT coalesce(max(seq), 0)::text AS seq FROM event_outbox WHERE org_id = $1`,
  // One event name after a position, oldest first, optionally from a time and above a total.
  // Step 18 fix: ORDER BY event_outbox.seq, the bigint column. A bare "seq"
  // means the OUTPUT column `seq::text AS seq`, which sorts as text ("98" after
  // "106"), so once a company's events crossed a digit boundary list_recent_events
  // put them out of order, and a poll page could skip events below the boundary.
  read: `
    SELECT seq::text AS seq, event_id::text AS event_id, name, data,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
      FROM event_outbox
     WHERE org_id = $1 AND name = ANY($2::text[]) AND seq > $3::bigint AND seq <= $4::bigint
       AND ($5::timestamptz IS NULL OR created_at >= $5::timestamptz)
       AND ($6::numeric IS NULL OR name <> 'order.created' OR (data->>'total')::numeric >= $6::numeric)
     ORDER BY event_outbox.seq
     LIMIT $7`,
  byId: `
    SELECT seq::text AS seq, event_id::text AS event_id, name, data,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
      FROM event_outbox WHERE org_id = $1 AND event_id = $2::uuid`,
  // list_recent_events: newest first, within a time window, before a position.
  recent: `
    SELECT seq::text AS seq, event_id::text AS event_id, name, data,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
      FROM event_outbox
     WHERE org_id = $1 AND name = ANY($2::text[]) AND created_at >= $3::timestamptz
       AND ($4::bigint IS NULL OR seq < $4::bigint)
     ORDER BY event_outbox.seq DESC
     LIMIT $5`,
  markPublished: `UPDATE event_outbox SET published_at = now() WHERE org_id = $1 AND event_id = $2::uuid AND published_at IS NULL RETURNING event_id::text AS event_id`,
  // Older than the grace period, so the first send after the commit has had its chance.
  unpublished: `
    SELECT event_id::text AS event_id, name FROM event_outbox
     WHERE org_id = $1 AND published_at IS NULL AND created_at < now() - ($2::int * interval '1 second')
     ORDER BY seq LIMIT $3`,
} as const;

/** The first day of the order's month, and the month as YYYY-MM. */
function monthOf(orderedAt: string): { first: string; month: string } {
  const month = orderedAt.slice(0, 7);
  return { first: `${month}-01`, month };
}

async function insertEvent(tx: Tx, orgId: string, name: EventName, data: object, dedupeKey: string | null, cause: EventCause): Promise<RecordedEvent | null> {
  const [row] = await tx.rows<{ event_id: string }>(OUTBOX_SQL.insert, [orgId, name, JSON.stringify(data), dedupeKey, cause.userId, cause.requestId.slice(0, 100)]);
  return row ? { eventId: row.event_id, name } : null;
}

/**
 * Writes a new order's events. Call it in the SAME transaction that saved the
 * order, while createOrder still holds the company's order lock.
 *
 *  - order.created, always.
 *  - sales.threshold_reached, when the company has a monthly target and the
 *    order's month has now reached it. The dedupe key 'month:YYYY-MM' and the
 *    unique index make it once per month even if the target is changed, the
 *    order is retried, or two orders race (the lock already serialises them).
 */
export async function recordOrderEvents(tx: Tx, orgId: string, order: OrderDetail, cause: EventCause): Promise<RecordedEvent[]> {
  const [settings] = await tx.rows<{ currency: Currency; monthly_sales_target: number | null }>(OUTBOX_SQL.settings, [orgId]);
  const currency = settings?.currency ?? null;
  const events: RecordedEvent[] = [];

  const created = await insertEvent(tx, orgId, ORDER_CREATED, orderCreatedPayload(order, currency), null, cause);
  if (created) events.push(created);

  const target = settings?.monthly_sales_target ?? null;
  if (target !== null) {
    const { first, month } = monthOf(order.ordered_at);
    const [{ total } = { total: 0 }] = await tx.rows<{ total: number }>(OUTBOX_SQL.monthTotal, [orgId, first]);
    if (total >= target) {
      const data = thresholdPayload({ month, total, threshold: target, currency, orderId: order.order_ref });
      const crossed = await insertEvent(tx, orgId, THRESHOLD_REACHED, data, `month:${month}`, cause);
      if (crossed) events.push(crossed); // null: this month's was already sent
    }
  }
  return events;
}

interface OutboxRow {
  seq: string;
  event_id: string;
  name: EventName;
  data: EventOccurrence["data"];
  created_at: string;
}

const toOccurrence = (row: OutboxRow): EventOccurrence => ({ eventId: row.event_id, name: row.name, timestamp: row.created_at, data: row.data });

// ── Positions (cursors) ──────────────────────────────────────────────────────
// A position is a company's event seq. It is shown to clients as "evt1.<seq>":
// opaque to them, versioned for us. It holds no company or user, and a forged
// one can only move a caller around in their OWN company's events, because
// every read is scoped by row-level security.

const CURSOR_PREFIX = "evt1.";
export const toCursor = (seq: string | bigint) => `${CURSOR_PREFIX}${seq}`;

/** The seq inside a cursor, or null when it isn't one of ours. */
export function fromCursor(cursor: string): string | null {
  if (!cursor.startsWith(CURSOR_PREFIX)) return null;
  const seq = cursor.slice(CURSOR_PREFIX.length);
  return /^\d{1,18}$/.test(seq) ? seq : null;
}

export interface ReadOptions {
  names: EventName[];
  /** Only events after this position; null means "from now" (nothing old). */
  afterSeq: string | null;
  /** Never older than this (the spec's maxAgeMs). */
  notBefore?: Date;
  /** order.created only: a total at or above this. */
  minTotal?: number;
  limit: number;
}

export interface ReadResult {
  events: EventOccurrence[];
  /** The position to ask from next time. */
  cursor: string;
  /** More events are waiting: ask again straight away. */
  hasMore: boolean;
}

/**
 * Events after a position, oldest first. The returned cursor is the last
 * event's position when more are waiting, else the newest committed position,
 * so the next call never sees an event twice or misses one that committed later.
 */
export async function readEvents(tx: Tx, orgId: string, options: ReadOptions): Promise<ReadResult> {
  const [{ seq: newest } = { seq: "0" }] = await tx.rows<{ seq: string }>(OUTBOX_SQL.maxSeq, [orgId]);
  // A null position means "start from now": nothing older is returned.
  const after = options.afterSeq ?? newest;
  if (BigInt(after) >= BigInt(newest)) return { events: [], cursor: toCursor(BigInt(after) > BigInt(newest) ? newest : after), hasMore: false };
  const limit = Math.max(1, Math.min(options.limit, MAX_EVENTS_PER_READ));
  const rows = await tx.rows<OutboxRow>(OUTBOX_SQL.read, [
    orgId,
    options.names,
    after,
    newest,
    options.notBefore?.toISOString() ?? null,
    options.minTotal ?? null,
    limit + 1,
  ]);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  return { events: page.map(toOccurrence), cursor: toCursor(hasMore ? page[page.length - 1]!.seq : newest), hasMore };
}

/**
 * For list_recent_events, the fallback for clients without the Events
 * extension: the newest events first, no older than `notBefore`. `beforeSeq`
 * (from the previous page's cursor) continues further back.
 */
export async function recentEvents(
  tx: Tx,
  orgId: string,
  options: { names: EventName[]; notBefore: Date; beforeSeq: string | null; limit: number },
): Promise<{ events: EventOccurrence[]; nextCursor: string | null }> {
  const limit = Math.max(1, Math.min(options.limit, MAX_EVENTS_PER_READ));
  const rows = await tx.rows<OutboxRow>(OUTBOX_SQL.recent, [orgId, options.names, options.notBefore.toISOString(), options.beforeSeq, limit + 1]);
  const page = rows.slice(0, limit);
  return { events: page.map(toOccurrence), nextCursor: rows.length > limit ? toCursor(page[page.length - 1]!.seq) : null };
}

/** One event by ID, in this company only (another company's ID finds nothing). */
export async function findEvent(tx: Tx, orgId: string, eventId: string): Promise<(EventOccurrence & { seq: string }) | null> {
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) return null;
  const [row] = await tx.rows<OutboxRow>(OUTBOX_SQL.byId, [orgId, eventId]);
  return row ? { ...toOccurrence(row), seq: row.seq } : null;
}

/** Marks an event handed to delivery. False if it was already published (a duplicate message). */
export async function markPublished(tx: Tx, orgId: string, eventId: string): Promise<boolean> {
  const rows = await tx.rows<{ event_id: string }>(OUTBOX_SQL.markPublished, [orgId, eventId]);
  return rows.length > 0;
}

/** For the cron relay: events that should have been published by now and weren't. */
export function unpublishedEvents(tx: Tx, orgId: string, olderThanSeconds: number, limit = MAX_EVENTS_PER_READ): Promise<RecordedEvent[]> {
  return tx
    .rows<{ event_id: string; name: EventName }>(OUTBOX_SQL.unpublished, [orgId, olderThanSeconds, limit])
    .then((rows) => rows.map((r) => ({ eventId: r.event_id, name: r.name })));
}
