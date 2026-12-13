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
  sku: string;
  quantity: number;
}

export interface Draft {
  draftId: string;
  notes: string | null;
  lines: DraftLine[];
  updatedAt: string;
  /** When the alarm will clear it if nobody touches it again. */
  expiresAt: string;
}

export interface DraftChange {
  notes?: string;
  /** Sets each SKU's quantity; 0 removes the line. SKUs are matched ignoring case. */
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
      CREATE TABLE IF NOT EXISTS order_draft (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        draft_id TEXT NOT NULL,
        notes TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS order_draft_lines (
        key TEXT PRIMARY KEY,
        sku TEXT NOT NULL,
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

  /** The current half-written purchase order, or null. It is not an order until it is saved to Neon. */
  getDraft(): Draft | null {
    const head = this.sql.exec<{ draft_id: string; notes: string | null; updated_at: number }>("SELECT draft_id, notes, updated_at FROM order_draft WHERE id = 1").toArray()[0];
    if (!head) return null;
    const lines = this.sql.exec<{ sku: string; quantity: number }>("SELECT sku, quantity FROM order_draft_lines ORDER BY position").toArray();
    return {
      draftId: head.draft_id,
      notes: head.notes,
      lines,
      updatedAt: new Date(head.updated_at).toISOString(),
      expiresAt: new Date(head.updated_at + DRAFT_TTL_MS).toISOString(),
    };
  }

  /**
   * Changes the half-written order (starting one if there is none). The caller
   * has already checked the SKUs against the company's catalog. All or nothing:
   * if the change would pass the line cap, nothing changes.
   */
  async changeDraft(change: DraftChange, now: number = Date.now()): Promise<ChangeResult> {
    let result: ChangeResult;
    try {
      result = this.ctx.storage.transactionSync((): ChangeResult => {
        const existing = this.sql.exec<{ draft_id: string }>("SELECT draft_id FROM order_draft WHERE id = 1").toArray()[0];
        if (!existing) this.sql.exec("INSERT INTO order_draft (id, draft_id, updated_at) VALUES (1, ?, ?)", crypto.randomUUID(), now);
        if (change.notes !== undefined) this.sql.exec("UPDATE order_draft SET notes = ? WHERE id = 1", change.notes);
        for (const line of change.lines ?? []) {
          const key = line.sku.toLowerCase();
          if (line.quantity === 0) {
            this.sql.exec("DELETE FROM order_draft_lines WHERE key = ?", key);
          } else {
            this.sql.exec(
              `INSERT INTO order_draft_lines (key, sku, quantity, position)
               VALUES (?, ?, ?, (SELECT coalesce(max(position), 0) + 1 FROM order_draft_lines))
               ON CONFLICT (key) DO UPDATE SET sku = excluded.sku, quantity = excluded.quantity`,
              key,
              line.sku.toUpperCase(),
              line.quantity,
            );
          }
        }
        const count = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM order_draft_lines").one().n;
        if (count > MAX_DRAFT_LINES) {
          throw new DraftTooLong(`A draft can have at most ${MAX_DRAFT_LINES} products; this change would make ${count}. Nothing was changed.`);
        }
        this.sql.exec("UPDATE order_draft SET updated_at = ? WHERE id = 1", now);
        return { ok: true, draft: this.getDraft()! };
      });
    } catch (error) {
      if (error instanceof DraftTooLong) return { ok: false, reason: error.message };
      throw error;
    }
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return result;
  }

  /**
   * Clears the draft. With a draftId, only if it is still that draft, so a
   * list the user started meanwhile is never thrown away.
   */
  async clearDraft(draftId?: string): Promise<boolean> {
    const head = this.sql.exec<{ draft_id: string }>("SELECT draft_id FROM order_draft WHERE id = 1").toArray()[0];
    if (!head || (draftId !== undefined && head.draft_id !== draftId)) return false;
    this.sql.exec("DELETE FROM order_draft_lines");
    this.sql.exec("DELETE FROM order_draft");
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  /**
   * The clean-up timer. Clears a draft left untouched for a day. When no
   * requests arrive, the object is evicted from memory; its storage stays, and
   * the alarm wakes it just for this.
   */
  async alarm(): Promise<void> {
    const head = this.sql.exec<{ updated_at: number }>("SELECT updated_at FROM order_draft WHERE id = 1").toArray()[0];
    if (!head) return;
    const due = head.updated_at + DRAFT_TTL_MS;
    if (Date.now() >= due) {
      this.sql.exec("DELETE FROM order_draft_lines");
      this.sql.exec("DELETE FROM order_draft");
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

