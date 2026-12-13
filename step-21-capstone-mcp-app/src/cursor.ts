/**
 * Page cursors for every list tool, sealed to the company and person they were
 * made for (book lesson 18.12, rule 4).
 *
 * A cursor is the position of the last row on a page ("keyset" paging, see
 * inventory.ts) and which list it belongs to, plus a version, then an HMAC over
 * the company, the user and that position. The company and user aren't written into the cursor (the model
 * never sees their ids); they are only part of what the HMAC signs. So a
 * cursor only opens for the same company AND the same person who got it:
 * pasted into anyone else's call, edited, or from an older format, it is
 * refused, and the caller starts again from page one.
 *
 * Row-level security already stops a foreign cursor from reading another
 * company's rows; sealing means it isn't even accepted.
 */
import type { TenantContext } from "./tenant";

export interface Position {
  /** Which list this cursor is for ("stock", "purchase_orders"), so one list's cursor can't open another's page. */
  k: string;
  /** The id of the last row on the page (bigint, as text). */
  id: string;
}

export interface CursorSealer {
  seal(ctx: Pick<TenantContext, "orgId" | "userId">, position: Position): Promise<string>;
  /** Returns null for anything that isn't a cursor we made for this company and user. */
  open(ctx: Pick<TenantContext, "orgId" | "userId">, cursor: string): Promise<Position | null>;
}

const VERSION = 2;
const encoder = new TextEncoder();

const toB64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const fromB64url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/**
 * Builds a sealer from the server's secret. The HMAC key is DERIVED (HKDF) for
 * this one purpose, so a cursor's signature can never be confused with a
 * session cookie or a token, which use the same secret differently.
 */
export async function cursorSealer(secret: string): Promise<CursorSealer> {
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode("stockroom:list-cursor") },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
  // "\n" can't appear in an id or in the base64url payload, so the fields can't run into each other.
  const signed = (ctx: Pick<TenantContext, "orgId" | "userId">, payload: string) => encoder.encode(`${ctx.orgId}\n${ctx.userId}\n${payload}`);

  return {
    async seal(ctx, position) {
      const payload = toB64url(encoder.encode(JSON.stringify({ v: VERSION, k: position.k, id: position.id })));
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed(ctx, payload)));
      return `${payload}.${toB64url(mac)}`;
    },
    async open(ctx, cursor) {
      try {
        const [payload, mac, extra] = cursor.split(".");
        if (!payload || !mac || extra !== undefined) return null;
        // crypto.subtle.verify compares in constant time.
        if (!(await crypto.subtle.verify("HMAC", key, fromB64url(mac), signed(ctx, payload)))) return null;
        const p = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as { v?: unknown; k?: unknown; id?: unknown };
        if (p.v === VERSION && typeof p.k === "string" && /^[a-z_]{1,30}$/.test(p.k) && typeof p.id === "string" && /^\d{1,18}$/.test(p.id)) {
          return { k: p.k, id: p.id };
        }
      } catch {
        // not base64url, not JSON: not ours
      }
      return null;
    },
  };
}
