/**
 * EventHub (step 15): ONE Durable Object per company, named "org:<orgId>"
 * (tenantObjectName(ctx, "company")) from the verified token, never from
 * input. It holds the company's webhook subscriptions and delivers each event
 * to them.
 *
 * Why one per company (the trade-off is in NOTES.md): sales.threshold_reached
 * is a company-wide event, so one object that knows every subscriber in the
 * company can fan it out in one place. The cost is that one object holds every
 * member's subscriptions, so each subscription records its person, and every
 * delivery re-checks that person's CURRENT membership in D1 before sending:
 * someone removed from the company stops receiving events at the next one,
 * and their subscriptions are deleted.
 *
 * Poll needs nothing here: it reads the outbox in Neon directly.
 *
 * Duplicates: the queue delivers at least once and the cron relay may resend.
 * Every (subscription, event) pair is recorded the first time it is sent, so
 * a second copy of the same event is skipped, not sent again.
 *
 * Callback secrets are stored here (Durable Object storage is encrypted at
 * rest) and never logged, returned or sent anywhere but in the HMAC.
 */
import { DurableObject } from "cloudflare:workers";
import { checkMembership, tenantObjectName, type TenantContext } from "./tenant";
import { matchesArgs, type EventName, type EventOccurrence } from "./events";
import { dohResolver, parseSecret, sendWebhook, newWebhookId, subscriptionId, verifyCallback, checkCallbackUrl, type DeliveryError, type Resolver } from "./webhooks";
import { logEvent } from "./log";

/** A subscription lasts a day unless refreshed; at most a week. */
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** A verified callback stays verified (per person and URL) this long. */
export const VERIFIED_FOR_MS = 7 * 24 * 60 * 60 * 1000;
/** Caps, so one person or company can't make the hub send unbounded traffic. */
export const MAX_SUBSCRIPTIONS_PER_USER = 10;
export const MAX_SUBSCRIPTIONS_PER_COMPANY = 100;
/** Delivery records are kept this long, to recognise late duplicates. */
export const DELIVERY_MEMORY_MS = 7 * 24 * 60 * 60 * 1000;

export interface SubscribeInput {
  orgId: string;
  userId: string;
  requestId: string;
  name: EventName;
  /** Already checked against the event's inputSchema. */
  args: Record<string, unknown>;
  url: string;
  secret: string;
  /** undefined: our default; null: "no expiry" asked, capped at MAX_TTL_MS. */
  ttlMs?: number | null;
}

export type SubscribeResult =
  | { ok: true; id: string; refreshBefore: string }
  | { ok: false; kind: "invalid"; message: string }
  | { ok: false; kind: "callback"; reason: DeliveryError; message: string }
  | { ok: false; kind: "limit"; message: string; limit: number };

export interface UnsubscribeInput {
  orgId: string;
  userId: string;
  name: EventName;
  args: Record<string, unknown>;
  url: string;
}

/** What one delivery pass did, for the consumer's log line and the tests. */
export interface DeliveryReport {
  matched: number;
  delivered: number;
  duplicates: number;
  /** Subscriptions dropped because their person left the company or lost access. */
  removed: number;
  failed: number;
  /** Some delivery may succeed later: the queue should retry the message. */
  retry: boolean;
}

type SubscriptionRow = {
  id: string;
  user_id: string;
  url: string;
  name: string;
  args: string;
  secret: string;
  expires_at: number;
};

export class EventHub extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  /** Outbound HTTP and DNS. Tests replace these inside runInDurableObject. */
  fetcher: typeof fetch = (input, init) => fetch(input, init);
  resolver: Resolver = dohResolver;
  now: () => number = () => Date.now();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        url TEXT NOT NULL,
        name TEXT NOT NULL,
        args TEXT NOT NULL,
        secret TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS subscriptions_name ON subscriptions (name);
      CREATE TABLE IF NOT EXISTS verified (
        user_id TEXT NOT NULL,
        url TEXT NOT NULL,
        until INTEGER NOT NULL,
        PRIMARY KEY (user_id, url)
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        sub_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        webhook_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'given_up')),
        attempts INTEGER NOT NULL,
        last_error TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (sub_id, event_id)
      );
    `);
  }

  /**
   * The hub belongs to the company in its name. The first call records that
   * company; a call for any other company is refused (defence in depth: the
   * name already comes from the verified token).
   */
  private ownCompany(orgId: string): void {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'org_id'").toArray()[0];
    if (!row) this.sql.exec("INSERT INTO meta (key, value) VALUES ('org_id', ?)", orgId);
    else if (row.value !== orgId) throw new Error("This event hub belongs to another company.");
  }

  /** Creates or refreshes a webhook subscription (events/subscribe). */
  async subscribe(input: SubscribeInput): Promise<SubscribeResult> {
    this.ownCompany(input.orgId);
    const key = parseSecret(input.secret);
    if (!key) return { ok: false, kind: "invalid", message: "delivery.secret must be 'whsec_' followed by base64 of 24 to 64 random bytes." };
    const check = await checkCallbackUrl(input.url, this.resolver);
    if (!check.ok) return { ok: false, kind: "invalid", message: check.reason };

    const now = this.now();
    const id = await subscriptionId(`${input.orgId}/${input.userId}`, input.url, input.name, input.args);
    const existing = this.sql.exec<{ id: string }>("SELECT id FROM subscriptions WHERE id = ?", id).toArray()[0];
    if (!existing) {
      const mine = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions WHERE user_id = ? AND expires_at > ?", input.userId, now).one().n;
      if (mine >= MAX_SUBSCRIPTIONS_PER_USER) return { ok: false, kind: "limit", limit: MAX_SUBSCRIPTIONS_PER_USER, message: `You already have ${mine} event subscriptions; remove one first.` };
      const all = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions WHERE expires_at > ?", now).one().n;
      if (all >= MAX_SUBSCRIPTIONS_PER_COMPANY) return { ok: false, kind: "limit", limit: MAX_SUBSCRIPTIONS_PER_COMPANY, message: "Your company has reached its limit of event subscriptions." };
    }

    // Prove the receiver wants these events before sending any (once per person and URL).
    const verified = this.sql.exec<{ until: number }>("SELECT until FROM verified WHERE user_id = ? AND url = ?", input.userId, input.url).toArray()[0];
    if (!verified || verified.until <= now) {
      const result = await verifyCallback({ url: input.url, key, subscriptionId: id }, this.resolver, this.fetcher);
      if (!result.ok) {
        logEvent({ event: "event_subscription_refused", requestId: input.requestId, orgId: input.orgId, userId: input.userId, reason: result.error });
        return { ok: false, kind: "callback", reason: result.error, message: `The callback URL didn't pass verification (${result.error}).` };
      }
      this.sql.exec(
        "INSERT INTO verified (user_id, url, until) VALUES (?, ?, ?) ON CONFLICT (user_id, url) DO UPDATE SET until = excluded.until",
        input.userId, input.url, now + VERIFIED_FOR_MS,
      );
    }

    const ttl = input.ttlMs === undefined ? DEFAULT_TTL_MS : input.ttlMs === null ? MAX_TTL_MS : Math.min(Math.max(input.ttlMs, 60_000), MAX_TTL_MS);
    const expiresAt = now + ttl;
    // A refresh replaces the secret and the expiry; the identity never changes.
    this.sql.exec(
      `INSERT INTO subscriptions (id, user_id, url, name, args, secret, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET secret = excluded.secret, expires_at = excluded.expires_at`,
      id, input.userId, input.url, input.name, JSON.stringify(input.args), input.secret, expiresAt, now,
    );
    await this.scheduleCleanup();
    logEvent({ event: existing ? "event_subscription_refreshed" : "event_subscription_created", requestId: input.requestId, orgId: input.orgId, userId: input.userId, subscription: id, name: input.name });
    return { ok: true, id, refreshBefore: new Date(expiresAt).toISOString() };
  }

  /** Removes a subscription (events/unsubscribe). Only the caller's own: the id includes the person. */
  async unsubscribe(input: UnsubscribeInput): Promise<boolean> {
    this.ownCompany(input.orgId);
    const id = await subscriptionId(`${input.orgId}/${input.userId}`, input.url, input.name, input.args);
    const removed = this.sql.exec("DELETE FROM subscriptions WHERE id = ?", id).rowsWritten > 0;
    this.sql.exec("DELETE FROM deliveries WHERE sub_id = ?", id);
    return removed;
  }

  /** How many live subscriptions this person has (for the tests and list_recent_events). */
  subscriptionCount(userId?: string): number {
    const now = this.now();
    return userId
      ? this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions WHERE user_id = ? AND expires_at > ?", userId, now).one().n
      : this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions WHERE expires_at > ?", now).one().n;
  }

  /**
   * Sends one event to every live subscription for it in this company, once
   * each. Called by the events queue consumer with an event it read from THIS
   * company's outbox.
   */
  async deliver(orgId: string, requestId: string, occurrence: EventOccurrence): Promise<DeliveryReport> {
    this.ownCompany(orgId);
    const now = this.now();
    const report: DeliveryReport = { matched: 0, delivered: 0, duplicates: 0, removed: 0, failed: 0, retry: false };
    const subs = this.sql.exec<SubscriptionRow>("SELECT id, user_id, url, name, args, secret, expires_at FROM subscriptions WHERE name = ? AND expires_at > ?", occurrence.name, now).toArray();
    const allowed = new Map<string, boolean>();

    for (const sub of subs) {
      if (!matchesArgs(occurrence.name, JSON.parse(sub.args), occurrence.data)) continue;
      report.matched++;

      // Authority at delivery time: is this person STILL in the company?
      if (!allowed.has(sub.user_id)) {
        const result = await checkMembership(this.env.DB, sub.user_id, orgId, requestId);
        allowed.set(sub.user_id, result.ok);
      }
      if (!allowed.get(sub.user_id)) {
        this.sql.exec("DELETE FROM subscriptions WHERE user_id = ?", sub.user_id);
        this.sql.exec("DELETE FROM verified WHERE user_id = ?", sub.user_id);
        report.removed++;
        logEvent({ event: "event_subscription_removed", requestId, orgId, userId: sub.user_id, reason: "no_longer_member" });
        continue;
      }

      const done = this.sql.exec<{ state: string; webhook_id: string; attempts: number }>("SELECT state, webhook_id, attempts FROM deliveries WHERE sub_id = ? AND event_id = ?", sub.id, occurrence.eventId).toArray()[0];
      if (done && done.state !== "pending") {
        report.duplicates++;
        continue;
      }
      // The same webhook-id on every retry of this delivery, as the spec asks.
      const webhookId = done?.webhook_id ?? newWebhookId();
      const key = parseSecret(sub.secret)!;
      const body = JSON.stringify({ eventId: occurrence.eventId, name: occurrence.name, timestamp: occurrence.timestamp, data: occurrence.data, cursor: occurrence.cursor ?? null });
      const sent = await sendWebhook({ url: sub.url, key, webhookId, subscriptionId: sub.id, body }, this.resolver, this.fetcher, this.now);
      const attempts = (done?.attempts ?? 0) + 1;
      const state = sent.ok ? "sent" : sent.retryable ? "pending" : "given_up";
      this.sql.exec(
        `INSERT INTO deliveries (sub_id, event_id, webhook_id, state, attempts, last_error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (sub_id, event_id) DO UPDATE SET state = excluded.state, attempts = excluded.attempts, last_error = excluded.last_error, updated_at = excluded.updated_at`,
        sub.id, occurrence.eventId, webhookId, state, attempts, sent.ok ? null : sent.error, now,
      );
      if (sent.ok) report.delivered++;
      else {
        report.failed++;
        if (sent.retryable) report.retry = true;
        logEvent({ event: "event_delivery_failed", requestId, orgId, userId: sub.user_id, subscription: sub.id, eventId: occurrence.eventId, error: sent.error, status: sent.ok ? undefined : sent.status }, "log");
      }
    }
    return report;
  }

  /** The queue gave up on an event (dead-letter): stop treating its deliveries as pending. */
  giveUp(orgId: string, eventId: string): number {
    this.ownCompany(orgId);
    return this.sql.exec("UPDATE deliveries SET state = 'given_up', updated_at = ? WHERE event_id = ? AND state = 'pending'", this.now(), eventId).rowsWritten;
  }

  private async scheduleCleanup(): Promise<void> {
    const next = this.sql.exec<{ at: number | null }>("SELECT min(expires_at) AS at FROM subscriptions").one().at;
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  /** Clears expired subscriptions, stale verifications and old delivery records. */
  async alarm(): Promise<void> {
    const now = this.now();
    this.sql.exec("DELETE FROM subscriptions WHERE expires_at <= ?", now);
    this.sql.exec("DELETE FROM verified WHERE until <= ?", now);
    this.sql.exec("DELETE FROM deliveries WHERE updated_at <= ?", now - DELIVERY_MEMORY_MS);
    await this.scheduleCleanup();
  }
}

/** The company's hub. The name comes ONLY from the verified company ID. */
export function eventHubFor(ns: DurableObjectNamespace<EventHub>, tenant: Pick<TenantContext, "orgId">): DurableObjectStub<EventHub> {
  return ns.getByName(tenantObjectName({ orgId: tenant.orgId, userId: "-" }, "company"));
}
