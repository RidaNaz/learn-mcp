/**
 * Publishing events (step 15): from the outbox, through a Cloudflare Queue,
 * to each company's EventHub.
 *
 *   create_order ──commit──▶ publishEvents() ──▶ events queue ──▶ consumeEvents()
 *        │ (outbox row in the same transaction)                   │ reads the row in THIS company
 *        └── cron relay, every minute: re-sends rows still        │ hands it to the company's EventHub
 *            unpublished after a minute                           ▼ marks it published
 *
 *  - publishEvents() runs after the order committed. If the send fails, the
 *    tool still answers "Saved" (the order IS saved) and the relay sends the
 *    event a minute later. A slow client never holds up the tool: delivery to
 *    clients happens in the consumer, not in the tool call.
 *  - Every message carries the tenant envelope. The consumer re-checks the
 *    company is still open and reads the event from THAT company's outbox
 *    (row-level security), so an event ID can never pull another company's
 *    event. People are checked one by one, at delivery, in the EventHub.
 *  - The person who caused the event is NOT re-checked before delivery: the
 *    order was made while they were allowed, and an event reports a fact, it
 *    doesn't act for them. Each RECEIVER is re-checked instead.
 *  - Delivery is at least once. A redelivered message finds the outbox row
 *    already published and the hub's delivery records, so nobody gets it twice.
 */
import { z } from "zod";
import type { SalesDb } from "./db";
import { findEvent, markPublished, unpublishedEvents, toCursor, type RecordedEvent } from "./outbox";
import { openCompanies, openCompany, type TenantContext, type TenantEnvelope } from "./tenant";
import type { DeliveryReport } from "./event-hub";
import type { EventOccurrence } from "./events";
import { errorSummary, logEvent } from "./log";
import { inSpan } from "./trace";

/** The relay's identity: work with no person behind it (book lesson 20.14), named in every log line. */
export const RELAY_IDENTITY = "service:event-relay";
/** An unpublished event older than this is the relay's to send. */
export const RELAY_AFTER_SECONDS = 60;

export const eventMessage = z.strictObject({
  v: z.literal(1),
  envelope: z.strictObject({ orgId: z.string().min(1).max(64), userId: z.string().min(1).max(64), requestId: z.string().min(1).max(100) }),
  eventId: z.uuid(),
});
export type EventMessage = z.infer<typeof eventMessage>;

/** What the consumers need, handed in by index.ts (the one file that turns a company into a database). */
export interface EventDeps {
  db: D1Database;
  databaseFor: (company: Pick<TenantContext, "tier" | "databaseBinding">) => SalesDb;
  /** The company's EventHub (or, in tests, a stand-in). */
  hubFor: (orgId: string) => {
    deliver(orgId: string, requestId: string, occurrence: EventOccurrence): Promise<DeliveryReport>;
    giveUp(orgId: string, eventId: string): Promise<number> | number;
  };
}

/** Seconds before retry n: 15 s, 60 s, 4 min, 16 min (the spec's "a few tries in about 15 minutes"). */
export const eventRetryDelay = (attempts: number) => 15 * 4 ** Math.max(0, attempts - 1);

/**
 * Sends the events a transaction just committed. Never throws: a failure here
 * is logged and left to the relay, because the order is already saved.
 */
export async function publishEvents(queue: Queue<EventMessage>, envelope: TenantEnvelope, events: RecordedEvent[]): Promise<boolean> {
  if (events.length === 0) return true;
  try {
    await inSpan("queue.send", { ...envelope, queue: "events", messages: events.length }, () => queue.sendBatch(events.map((e) => ({ body: { v: 1 as const, envelope, eventId: e.eventId } }))));
    return true;
  } catch (error) {
    logEvent({ event: "event_publish_deferred", ...envelope, count: events.length, message: errorSummary(error) }, "log");
    return false;
  }
}

export type EventOutcome =
  | { kind: "delivered"; report: DeliveryReport }
  | { kind: "retry"; report: DeliveryReport }
  | { kind: "dropped"; reason: string };

/** Handles one message of the events queue. */
export async function handleEventMessage(deps: EventDeps, body: unknown): Promise<EventOutcome> {
  const parsed = eventMessage.safeParse(body);
  if (!parsed.success) return { kind: "dropped", reason: "malformed message" };
  const { envelope, eventId } = parsed.data;

  const company = await openCompany(deps.db, envelope.orgId);
  if (!company) return { kind: "dropped", reason: "company closed or not set up" };
  const sales = deps.databaseFor(company);

  // Read in THIS company's outbox only: an ID from elsewhere finds nothing.
  const event = await sales.forTenant(envelope, (tx) => findEvent(tx, envelope.orgId, eventId), { readOnly: true });
  if (!event) return { kind: "dropped", reason: "no such event in this company" };

  const { seq, ...occurrence } = event;
  const report = await deps.hubFor(envelope.orgId).deliver(envelope.orgId, envelope.requestId, { ...occurrence, cursor: toCursor(seq) });
  // Published = handed to the hub. Retries of failing receivers happen through
  // this message's own retries; the relay doesn't need to send it again.
  await sales.forTenant(envelope, (tx) => markPublished(tx, envelope.orgId, eventId));
  return report.retry ? { kind: "retry", report } : { kind: "delivered", report };
}

/** The events queue consumer. */
export async function consumeEvents(batch: MessageBatch<unknown>, deps: EventDeps): Promise<void> {
  for (const message of batch.messages) {
    const envelope = (message.body as Partial<EventMessage>)?.envelope;
    try {
      const outcome = await handleEventMessage(deps, message.body);
      logEvent({ event: "event_message", requestId: envelope?.requestId, orgId: envelope?.orgId, userId: envelope?.userId, outcome: outcome.kind, ...(outcome.kind === "dropped" ? { reason: outcome.reason } : outcome.report) });
      if (outcome.kind === "retry") message.retry({ delaySeconds: eventRetryDelay(message.attempts) });
      else message.ack();
    } catch (error) {
      // Neon, Hyperdrive or the hub briefly unreachable: try again later.
      logEvent({ event: "event_message_error", requestId: envelope?.requestId, orgId: envelope?.orgId, message: errorSummary(error) }, "error");
      message.retry({ delaySeconds: eventRetryDelay(message.attempts) });
    }
  }
}

/**
 * The events dead-letter consumer: a message that kept failing. Marks the
 * event published (so the relay stops resending it) and tells the hub to stop
 * treating its deliveries as pending. Logged, with ids only.
 */
export async function consumeEventDeadLetters(batch: MessageBatch<unknown>, deps: EventDeps): Promise<void> {
  for (const message of batch.messages) {
    const parsed = eventMessage.safeParse(message.body);
    if (!parsed.success) {
      message.ack();
      continue;
    }
    const { envelope, eventId } = parsed.data;
    try {
      const company = await openCompany(deps.db, envelope.orgId);
      if (company) {
        await deps.databaseFor(company).forTenant(envelope, (tx) => markPublished(tx, envelope.orgId, eventId));
        await deps.hubFor(envelope.orgId).giveUp(envelope.orgId, eventId);
      }
      logEvent({ event: "event_dead_letter", ...envelope, eventId }, "log");
      message.ack();
    } catch {
      message.retry({ delaySeconds: 60 });
    }
  }
}

/**
 * The cron relay (every minute): for each open company, re-sends events that
 * committed but were never published (the send after the commit failed, or
 * the Worker stopped in between). Runs as RELAY_IDENTITY, with only what it
 * needs: it reads outbox IDs and sends queue messages, nothing else.
 */
export async function relayUnpublished(deps: Pick<EventDeps, "db" | "databaseFor">, queue: Queue<EventMessage>, now = new Date()): Promise<{ companies: number; resent: number }> {
  const requestId = `relay-${now.toISOString()}`;
  let resent = 0;
  const companies = await openCompanies(deps.db);
  for (const company of companies) {
    try {
      const envelope = { orgId: company.orgId, userId: RELAY_IDENTITY, requestId };
      const stale = await deps.databaseFor(company).forTenant(envelope, (tx) => unpublishedEvents(tx, company.orgId, RELAY_AFTER_SECONDS), { readOnly: true });
      if (stale.length && (await publishEvents(queue, envelope, stale))) resent += stale.length;
    } catch (error) {
      // One company's database being down must not stop the others.
      logEvent({ event: "event_relay_error", requestId, orgId: company.orgId, userId: RELAY_IDENTITY, message: errorSummary(error) }, "error");
    }
  }
  if (resent) logEvent({ event: "event_relay", requestId, userId: RELAY_IDENTITY, companies: companies.length, resent });
  return { companies: companies.length, resent };
}
