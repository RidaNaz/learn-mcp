/**
 * UserState (step 11): one Durable Object per signed-in user, per company.
 *
 * Why a Durable Object: the Worker keeps nothing between requests (book lesson
 * 17.4), Workers KV can be briefly out of date, and Neon is for business
 * records. A draft order built over several tool calls and an exact per-user
 * rate limit need one place that every copy of the Worker reaches and that
 * agrees with itself. All requests for one object name go to ONE instance, and
 * it handles them one at a time, so two parallel calls can't both read a
 * stale count.
 *
 * Rules this file keeps:
 *  - The name is always tenantObjectName(tenant) = "org:<orgId>:user:<userId>",
 *    from the verified token (userStateFor below). No tool input ever names an
 *    object, so the model can't reach another user's draft.
 *  - Every method is synchronous inside the object (SQLite storage calls are
 *    synchronous, with no await between the read and the write), so each
 *    call is atomic.
 *  - This is NOT a business database: a submitted order goes to Neon, and the
 *    draft is only cleared after Neon has saved it.
 *  - The /mcp handler stays stateless (createMcpHandler). This object holds
 *    application state behind the verified user, not an MCP session (the old
 *    McpAgent kept one Durable Object per MCP session).
 */
import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

/** At most this many write-tool calls per user per minute (Stockroom's ask). */
export const RATE_LIMIT = { calls: 20, windowMs: 60_000 } as const;
/** A draft nobody has touched for this long is cleared by the alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** The same cap as create_order. */
export const MAX_DRAFT_LINES = 20;

export interface DraftLine {
  product: string;
  quantity: number;
}

export interface Draft {
  draftId: string;
  customer: string | null;
  orderedAt: string | null;
  lines: DraftLine[];
  updatedAt: string;
  /** When the alarm will clear it if nobody touches it again. */
  expiresAt: string;
}

export interface DraftChange {
  customer?: string;
  orderedAt?: string;
  /** Sets each product's quantity; 0 removes the line. Products are matched ignoring case. */
  lines?: DraftLine[];
}

export type RateResult = { ok: true; remaining: number } | { ok: false; retryAfterSeconds: number };

export type ChangeResult = { ok: true; draft: Draft } | { ok: false; reason: string };

export class UserState extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Tables are created once per object; IF NOT EXISTS makes it cheap after that.
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS write_calls (at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS draft (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        draft_id TEXT NOT NULL,
        customer TEXT,
        ordered_at TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS draft_lines (
        key TEXT PRIMARY KEY,
        product TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        position INTEGER NOT NULL
      );
    `);
  }

  /**
   * Counts one write-tool call, or refuses it. A sliding window: the calls of
   * the last 60 seconds. Read, decide and write happen with no await between
   * them, and the object runs one call at a time, so 25 simultaneous calls
   * let exactly 20 through.
   */
  checkRate(now: number = Date.now()): RateResult {
    const since = now - RATE_LIMIT.windowMs;
    this.sql.exec("DELETE FROM write_calls WHERE at <= ?", since);
    const rows = this.sql.exec<{ n: number; oldest: number | null }>("SELECT count(*) AS n, min(at) AS oldest FROM write_calls").one();
    if (rows.n >= RATE_LIMIT.calls) {
      // The oldest call leaves the window first; that's when one more is allowed.
      const waitMs = (rows.oldest ?? now) + RATE_LIMIT.windowMs - now;
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
    }
    this.sql.exec("INSERT INTO write_calls (at) VALUES (?)", now);
    return { ok: true, remaining: RATE_LIMIT.calls - rows.n - 1 };
  }

  /** The current draft, or null. */
  getDraft(): Draft | null {
    const head = this.sql
      .exec<{ draft_id: string; customer: string | null; ordered_at: string | null; updated_at: number }>("SELECT draft_id, customer, ordered_at, updated_at FROM draft WHERE id = 1")
      .toArray()[0];
    if (!head) return null;
    const lines = this.sql.exec<{ product: string; quantity: number }>("SELECT product, quantity FROM draft_lines ORDER BY position").toArray();
    return {
      draftId: head.draft_id,
      customer: head.customer,
      orderedAt: head.ordered_at,
      lines: lines.map((l) => ({ product: l.product, quantity: l.quantity })),
      updatedAt: new Date(head.updated_at).toISOString(),
      expiresAt: new Date(head.updated_at + DRAFT_TTL_MS).toISOString(),
    };
  }

  /**
   * Changes the draft (starting one if there is none). The caller has already
   * checked the customer and product names against the company's catalog.
   * All or nothing: if the change would pass the line cap, nothing changes.
   */
  async changeDraft(change: DraftChange, now: number = Date.now()): Promise<ChangeResult> {
    let result: ChangeResult;
    try {
      result = this.ctx.storage.transactionSync((): ChangeResult => {
      const existing = this.sql.exec<{ draft_id: string }>("SELECT draft_id FROM draft WHERE id = 1").toArray()[0];
      if (!existing) {
        this.sql.exec("INSERT INTO draft (id, draft_id, updated_at) VALUES (1, ?, ?)", crypto.randomUUID(), now);
      }
      if (change.customer !== undefined) this.sql.exec("UPDATE draft SET customer = ? WHERE id = 1", change.customer);
      if (change.orderedAt !== undefined) this.sql.exec("UPDATE draft SET ordered_at = ? WHERE id = 1", change.orderedAt);
      for (const line of change.lines ?? []) {
        const key = line.product.toLowerCase();
        if (line.quantity === 0) {
          this.sql.exec("DELETE FROM draft_lines WHERE key = ?", key);
        } else {
          this.sql.exec(
            `INSERT INTO draft_lines (key, product, quantity, position)
             VALUES (?, ?, ?, (SELECT coalesce(max(position), 0) + 1 FROM draft_lines))
             ON CONFLICT (key) DO UPDATE SET product = excluded.product, quantity = excluded.quantity`,
            key, line.product, line.quantity,
          );
        }
      }
      const count = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM draft_lines").one().n;
      if (count > MAX_DRAFT_LINES) {
        // Throwing rolls back the whole change.
        throw new DraftTooLong(`A draft can have at most ${MAX_DRAFT_LINES} products; this change would make ${count}. Nothing was changed.`);
      }
      this.sql.exec("UPDATE draft SET updated_at = ? WHERE id = 1", now);
      return { ok: true, draft: this.getDraft()! };
      });
    } catch (error) {
      // An RPC caller can't tell error classes apart, so a refused change
      // comes back as a plain result the tool can show.
      if (error instanceof DraftTooLong) return { ok: false, reason: error.message };
      throw error;
    }
    // A fresh day-long timer on every change: only a draft left alone is cleared.
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return result;
  }

  /**
   * Clears the draft. With a draftId (from submit_draft), only if it is still
   * that draft, so a draft the user started meanwhile is never thrown away.
   */
  async clearDraft(draftId?: string): Promise<boolean> {
    const head = this.sql.exec<{ draft_id: string }>("SELECT draft_id FROM draft WHERE id = 1").toArray()[0];
    if (!head || (draftId !== undefined && head.draft_id !== draftId)) return false;
    this.sql.exec("DELETE FROM draft_lines");
    this.sql.exec("DELETE FROM draft");
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  /**
   * The clean-up timer. Clears a draft left untouched for a day. When no
   * requests arrive, the object is evicted from memory; its storage stays, and
   * the alarm wakes it just for this.
   */
  async alarm(): Promise<void> {
    const head = this.sql.exec<{ updated_at: number }>("SELECT updated_at FROM draft WHERE id = 1").toArray()[0];
    if (!head) return;
    const due = head.updated_at + DRAFT_TTL_MS;
    if (Date.now() >= due) {
      this.sql.exec("DELETE FROM draft_lines");
      this.sql.exec("DELETE FROM draft");
      // Old rate-limit rows are useless after a minute; drop them too.
      this.sql.exec("DELETE FROM write_calls WHERE at <= ?", Date.now() - RATE_LIMIT.windowMs);
    } else {
      await this.ctx.storage.setAlarm(due);
    }
  }
}

/** Raised inside changeDraft's transaction to roll it back. */
class DraftTooLong extends Error {}

/**
 * The signed-in user's own object. The name comes ONLY from the verified
 * tenant context (company + user from the token), never from tool input, and
 * it includes the company, so the same person in two companies has two
 * separate objects (two drafts, two rate limits).
 */
export function userStateFor(ns: DurableObjectNamespace<UserState>, tenant: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return ns.getByName(tenantObjectName(tenant));
}

