/**
 * Webhook delivery for the Events extension (step 15), as pure functions the
 * EventHub Durable Object calls. Nothing here keeps state or knows a company:
 * the hub decides WHO gets an event; this file only decides HOW it is sent.
 *
 *  - Signing: Standard Webhooks, as the spec requires. webhook-signature is
 *    "v1," + base64(HMAC-SHA256(secret, webhook-id + "." + webhook-timestamp
 *    + "." + body)), with the secret the client sent as "whsec_<base64>".
 *  - webhook-id is generated per delivery (msg_<random>), reused on retries,
 *    and never derived from the eventId (the spec forbids it).
 *  - Callback URLs are checked HERE, not left to the platform: https only, no
 *    user:password, no local-looking names, and every address the name
 *    resolves to must be a public one. The check runs at subscribe time AND
 *    again before every delivery (a name can be re-pointed later), and
 *    redirects are never followed, because a redirect could point inside.
 *  - Each POST has a 5-second timeout. 410 and 413 are never retried.
 *
 * Known limit (NOTES.md): a Worker's fetch() takes a hostname, not an IP, so
 * the address we check and the one fetch() connects to come from two separate
 * lookups. Cloudflare's own outbound fetch can't reach private networks
 * anyway; this check is the defence we control.
 */

/** Spec limits. */
export const WEBHOOK_TIMEOUT_MS = 5_000;
export const MAX_BODY_BYTES = 256 * 1024;
/** Statuses that mean "don't try this delivery again". */
export const NO_RETRY_STATUSES = new Set([410, 413]);

const encoder = new TextEncoder();

// ── Secrets and signatures ──────────────────────────────────────────────────

/** The secret's key bytes, or null unless it is "whsec_" + base64 of 24 to 64 bytes. */
export function parseSecret(secret: unknown): Uint8Array | null {
  if (typeof secret !== "string" || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret) || secret.length > 200) return null;
  let raw: string;
  try {
    raw = atob(secret.slice("whsec_".length));
  } catch {
    return null;
  }
  if (raw.length < 24 || raw.length > 64) return null;
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const toBase64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

/** "v1,<base64 HMAC-SHA256>" over webhook-id, timestamp and the exact body bytes. */
export async function signWebhook(key: Uint8Array, webhookId: string, timestamp: number, body: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(`${webhookId}.${timestamp}.${body}`));
  return `v1,${toBase64(mac)}`;
}

/** A new delivery ID: msg_<random>, letters and digits only, as the spec asks. */
export function newWebhookId(kind = ""): string {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  return kind ? `msg_${kind}_${random}` : `msg_${random}`;
}

/** Equal strings, compared in time that doesn't depend on where they differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// ── Subscription identity ───────────────────────────────────────────────────

/** JSON with keys sorted at every level, so equal arguments give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The spec's subscription id: derived from (principal, callback URL, event
 * name, arguments), never chosen by the client. The principal is
 * "<orgId>/<userId>", so the same person in two companies gets two ids.
 */
export async function subscriptionId(principal: string, url: string, name: string, args: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(canonicalJson([principal, url, name, args ?? {}])));
  return `sub_${Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// ── Callback URL safety (SSRF) ──────────────────────────────────────────────

/** Looks up a name's A and AAAA addresses. Injected, so tests need no network. */
export type Resolver = (hostname: string) => Promise<string[]>;

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

function ipv4Parts(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return parts.map(Number);
}

/** True for any IPv4 address that isn't public (IANA special-purpose ranges). */
export function isPrivateIPv4(ip: string): boolean {
  const p = ipv4Parts(ip);
  if (!p) return true; // not an address we understand: refuse
  const [a, b, c] = p as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 || // this network, private, loopback, multicast and reserved
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local (cloud metadata lives here)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments, documentation
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** Expands an IPv6 address to eight 16-bit groups, or null. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase();
  if (text.includes("%")) return null; // zone IDs are link-local by definition
  let tail: number[] = [];
  const v4 = text.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const p = ipv4Parts(v4[1]!);
    if (!p) return null;
    tail = [(p[0]! << 8) | p[1]!, (p[2]! << 8) | p[3]!];
    text = text.slice(0, -v4[1]!.length) + "0:0";
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) => (s ? s.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)) : []);
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const groups = [...head, ...Array(Math.max(0, fill)).fill(0), ...rest];
  if (groups.length !== 8 || groups.some(Number.isNaN)) return null;
  if (tail.length) groups.splice(6, 2, ...tail);
  return groups;
}

/** True for any IPv6 address outside public global unicast (2000::/3, minus its special blocks). */
export function isPrivateIPv6(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (!g) return true;
  // An IPv4-mapped address (::ffff:a.b.c.d) is judged as the IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPrivateIPv4(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`);
  const first = g[0]!;
  if ((first & 0xe000) !== 0x2000) return true; // ::1, ::, fc00::/7, fe80::/10, ff00::/8 and the rest
  if (first === 0x2001 && g[1]! <= 0x01ff) return true; // 2001::/23: Teredo, benchmarking, ORCHID…
  if (first === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (first === 0x2002) return true; // 6to4 can wrap a private IPv4 address
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  return ip.includes(":") ? isPrivateIPv6(ip) : isPrivateIPv4(ip);
}

/**
 * Is this a callback URL we may send to? https only, no credentials, a
 * public-looking name, and every address it resolves to public.
 */
export async function checkCallbackUrl(raw: unknown, resolve: Resolver): Promise<UrlCheck> {
  if (typeof raw !== "string" || raw.length > 2048) return { ok: false, reason: "The callback URL must be a string of at most 2048 characters." };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "The callback URL isn't a valid URL." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "The callback URL must use https." };
  if (url.username || url.password) return { ok: false, reason: "The callback URL must not contain a user name or password." };
  if (url.port && url.port !== "443") return { ok: false, reason: "The callback URL must use the standard https port (443)." };
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  const literal = ipv4Parts(host) !== null || host.includes(":");
  if (literal) {
    if (isPrivateAddress(host)) return { ok: false, reason: "The callback URL points at a private or local address." };
    return { ok: true, url };
  }
  if (host === "localhost" || !host.includes(".") || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: "The callback URL's host looks local or internal." };
  }
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    return { ok: false, reason: "The callback URL's host couldn't be looked up." };
  }
  if (addresses.length === 0) return { ok: false, reason: "The callback URL's host has no address." };
  if (addresses.some(isPrivateAddress)) return { ok: false, reason: "The callback URL's host resolves to a private or local address." };
  return { ok: true, url };
}

/** The real resolver: A and AAAA records over DNS-over-HTTPS (Cloudflare's public resolver). */
export const dohResolver: Resolver = async (hostname) => {
  const lookups = ["A", "AAAA"].map(async (type) => {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) throw new Error(`DNS lookup failed (${res.status})`);
    const body = (await res.json()) as { Status?: number; Answer?: Array<{ type: number; data: string }> };
    // Only the final address records; CNAME steps are followed by the resolver.
    return (body.Answer ?? []).filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
  });
  return (await Promise.all(lookups)).flat();
};

// ── Sending ─────────────────────────────────────────────────────────────────

/** Matches the spec's deliveryStatus.lastError categories, plus our own refusals. */
export type DeliveryError = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed" | "redirect_refused" | "unsafe_url";

export type SendResult = { ok: true; status: number; body: string } | { ok: false; error: DeliveryError; status?: number; retryable: boolean };

export interface WebhookRequest {
  url: string;
  key: Uint8Array;
  webhookId: string;
  subscriptionId: string;
  body: string;
}

/** POSTs one signed message. Never follows a redirect; never throws. */
export async function sendWebhook(req: WebhookRequest, resolve: Resolver, fetcher: typeof fetch = fetch, now = () => Date.now()): Promise<SendResult> {
  // Checked again at delivery time: the name may point somewhere new by now.
  const check = await checkCallbackUrl(req.url, resolve);
  if (!check.ok) return { ok: false, error: "unsafe_url", retryable: false };
  if (encoder.encode(req.body).length > MAX_BODY_BYTES) return { ok: false, error: "http_4xx", status: 413, retryable: false };
  const timestamp = Math.floor(now() / 1000);
  let res: Response;
  try {
    res = await fetcher(check.url.toString(), {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": req.webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signWebhook(req.key, req.webhookId, timestamp, req.body),
        "x-mcp-subscription-id": req.subscriptionId,
      },
      body: req.body,
    });
  } catch (error) {
    const name = (error as { name?: string }).name;
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (name === "TimeoutError" || name === "AbortError") return { ok: false, error: "timeout", retryable: true };
    if (message.includes("tls") || message.includes("certificate") || message.includes("ssl")) return { ok: false, error: "tls_error", retryable: true };
    return { ok: false, error: "connection_refused", retryable: true };
  }
  const text = await res.text().catch(() => "");
  if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, body: text.slice(0, 2048) };
  if (res.status >= 300 && res.status < 400) return { ok: false, error: "redirect_refused", status: res.status, retryable: false };
  if (res.status >= 500 || res.status === 425 || res.status === 429) return { ok: false, error: "http_5xx", status: res.status, retryable: true };
  // Any other 4xx (including 410 and 413) won't change on a retry, except a request timeout.
  return { ok: false, error: "http_4xx", status: res.status, retryable: res.status === 408 && !NO_RETRY_STATUSES.has(res.status) };
}

/**
 * The verification handshake: a signed {"type":"verification","challenge"}
 * POST, which the receiver must answer with 2xx and the same challenge. Only
 * then do we send it real events.
 */
export async function verifyCallback(req: Omit<WebhookRequest, "webhookId" | "body">, resolve: Resolver, fetcher: typeof fetch = fetch): Promise<{ ok: true } | { ok: false; error: DeliveryError }> {
  const challenge = newWebhookId().slice(4);
  const sent = await sendWebhook({ ...req, webhookId: newWebhookId("verification"), body: JSON.stringify({ type: "verification", challenge }) }, resolve, fetcher);
  if (!sent.ok) return { ok: false, error: sent.error };
  let echoed: unknown;
  try {
    echoed = (JSON.parse(sent.body) as { challenge?: unknown }).challenge;
  } catch {
    return { ok: false, error: "challenge_failed" };
  }
  return typeof echoed === "string" && constantTimeEqual(echoed, challenge) ? { ok: true } : { ok: false, error: "challenge_failed" };
}
