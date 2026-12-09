/**
 * Step 15: events from the order to the subscriber, against the Neon dev branch.
 *
 *  - the outbox: create_order and submit_draft write their events in the order's
 *    own transaction; a rejected order writes none; the threshold fires once a month;
 *  - the protocol: server/discover advertises the extension, events/list,
 *    events/poll (no event twice, none missed), push refused as Unsupported;
 *  - publishing: the queue consumer reads the event from the envelope's company
 *    only; the cron relay re-sends what was never published;
 *  - the EventHub: verification before the first event, each event once per
 *    subscription even when delivered twice, a removed member's subscriptions
 *    dropped at the next event, and a hub that refuses another company.
 */
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EVENTS_EXTENSION_ID, ORDER_CREATED, THRESHOLD_REACHED, nextStep, type EventOccurrence } from "../src/events";
import { handleEventMessage, relayUnpublished, RELAY_IDENTITY, type EventDeps, type EventMessage } from "../src/event-queue";
import { eventHubFor, type DeliveryReport, type EventHub } from "../src/event-hub";
import { databaseFor } from "../src/router";
import { signWebhook, parseSecret } from "../src/webhooks";
import { RESOURCE, signedInClient, signUp, workerFetch, type TestUser } from "./helpers";
import { dropCompany, owner, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";

let nextId = 1;
/** One JSON-RPC request to /mcp as a 2026-07-28 client that declares the Events extension. */
async function rpc(token: string, method: string, params: Record<string, unknown> = {}): Promise<Rpc> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  if (typeof params.name === "string") headers["mcp-name"] = params.name;
  const body = {
    jsonrpc: "2.0",
    id: nextId++,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "step-18-security-test", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": { extensions: { [EVENTS_EXTENSION_ID]: {} } },
      },
    },
  };
  const res = await workerFetch(RESOURCE, { method: "POST", headers, body: JSON.stringify(body) });
  const raw = await res.text();
  const json = raw.trimStart().startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
  expect(json, `${method}: HTTP ${res.status} ${raw.slice(0, 300)}`).not.toBe("");
  return JSON.parse(json) as Rpc;
}

interface Company {
  client: Client;
  user: TestUser;
  orgId: string;
  token: string;
}
const companies: string[] = [];
async function company(name: string): Promise<Company> {
  const s = await signedInClient(name);
  companies.push(s.orgId);
  await seedCompany(s.orgId);
  return s;
}
afterAll(() => Promise.all(companies.map((id) => dropCompany(id))));

const order = { customer: "City Mart", items: [{ product: "Red lentils 1kg", quantity: 2 }] };
async function createOrder(c: Company, extra: Record<string, unknown> = {}): Promise<{ order_ref: string; total: number }> {
  const r = await c.client.callTool({ name: "create_order", arguments: { ...order, ...extra } });
  expect(r.isError, text(r)).toBeFalsy();
  return r.structuredContent as { order_ref: string; total: number };
}
type OutboxRow = { event_id: string; name: string; data: Record<string, unknown>; caused_by: string; seq: string };
const outbox = (orgId: string) => owner().query(`SELECT event_id::text, name, data, caused_by, seq::text FROM public.event_outbox WHERE org_id = $1 ORDER BY event_outbox.seq`, [orgId]) as unknown as Promise<OutboxRow[]>;

let a: Company;
let b: Company;
beforeAll(async () => {
  [a, b] = await Promise.all([company("Ayesha"), company("Bilal")]);
});

describe("the outbox: events are written with the order, or not at all", () => {
  it("create_order writes one order.created with the small payload, in the same transaction", async () => {
    const before = (await outbox(a.orgId)).length;
    const saved = await createOrder(a);
    const rows = await outbox(a.orgId);
    expect(rows).toHaveLength(before + 1);
    const event = rows.at(-1)!;
    expect(event.name).toBe(ORDER_CREATED);
    expect(event.caused_by).toBe(a.user.userId);
    expect(event.data).toEqual({ orderId: saved.order_ref, total: saved.total, currency: null, customerName: "City Mart", itemCount: 1, orderedAt: new Date().toISOString().slice(0, 10) });
    expect(JSON.stringify(event.data)).not.toMatch(/@|city"|org/i);
  });

  it("a rejected order (unknown product) leaves no event behind", async () => {
    const before = (await outbox(a.orgId)).length;
    const r = await a.client.callTool({ name: "create_order", arguments: { customer: "City Mart", items: [{ product: "No such thing", quantity: 1 }] } });
    expect(r.isError).toBe(true);
    expect(await outbox(a.orgId)).toHaveLength(before);
  });

  it("submit_draft writes its order.created in the same transaction", async () => {
    const before = (await outbox(a.orgId)).length;
    const add = await a.client.callTool({ name: "add_to_draft", arguments: { customer: "City Mart", items: [{ product: "Red lentils 1kg", quantity: 1 }] } });
    expect(add.isError, text(add)).toBeFalsy();
    const first = await a.client.callTool({ name: "submit_draft", arguments: {} });
    expect(first.isError, text(first)).toBeFalsy();
    expect(await outbox(a.orgId)).toHaveLength(before + 1);
  });

  it("sales.threshold_reached fires once per month, when the month's sales reach the target", async () => {
    const settings = await a.client.callTool({ name: "update_company_settings", arguments: { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000, monthly_sales_target: 1 } });
    expect(settings.isError, text(settings)).toBeFalsy();
    expect(text(settings)).toContain("Monthly sales target: PKR 1");
    const first = await createOrder(a);
    await createOrder(a);
    const thresholds = (await outbox(a.orgId)).filter((r) => r.name === THRESHOLD_REACHED);
    expect(thresholds).toHaveLength(1);
    expect(thresholds[0]!.data).toMatchObject({ month: new Date().toISOString().slice(0, 7), threshold: 1, currency: "PKR", orderId: first.order_ref });
    // The order event now carries the company's currency.
    expect((await outbox(a.orgId)).filter((r) => r.name === ORDER_CREATED).at(-1)!.data.currency).toBe("PKR");
  });

  it("a company without a target never gets a threshold event", async () => {
    await createOrder(b);
    expect((await outbox(b.orgId)).some((r) => r.name === THRESHOLD_REACHED)).toBe(false);
  });
});

describe("the protocol: discover, list, poll, and no push", () => {
  it("server/discover advertises the extension (and ChatGPT's plain events key)", async () => {
    const r = await rpc(a.token, "server/discover");
    const caps = r.result!.capabilities as { extensions?: Record<string, unknown>; events?: unknown };
    expect(caps.extensions?.[EVENTS_EXTENSION_ID]).toEqual({});
    expect(caps.events).toEqual({});
  });

  it("events/list returns both events with closed schemas", async () => {
    const r = await rpc(a.token, "events/list");
    const events = r.result!.events as Array<{ name: string; delivery: string[]; payloadSchema: { additionalProperties: boolean } }>;
    expect(events.map((e) => e.name)).toEqual([ORDER_CREATED, THRESHOLD_REACHED]);
    expect(events.every((e) => e.payloadSchema.additionalProperties === false && !e.delivery.includes("push"))).toBe(true);
  });

  it("each event's description leads to real next steps: tools this server has, and the events skill (step 15, prompt 5)", async () => {
    const r = await rpc(a.token, "events/list");
    const events = r.result!.events as Array<{ name: string; description: string }>;
    const tools = new Set((await a.client.listTools()).tools.map((t) => t.name));
    for (const e of events) {
      const named = [...new Set(e.description.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])].filter((n) => n !== "monthly_sales_target");
      expect(named.length, e.name).toBeGreaterThan(0);
      expect(named.filter((n) => !tools.has(n)), e.name).toEqual([]);
      expect(e.description, e.name).toContain("respond-to-sales-events");
    }
    // The threshold event points at the chart widget and a report TASK, offered and never started on its own.
    const threshold = events.find((e) => e.name === THRESHOLD_REACHED)!.description;
    expect(threshold).toMatch(/get_sales_summary[\s\S]*generate_sales_report/);
    expect(threshold).toMatch(/only after the user agrees/i);
  });

  it("the Next: hints in list_recent_events name only tools this server has, and the report waits for the user", async () => {
    const tools = new Set((await a.client.listTools()).tools.map((t) => t.name));
    const order: EventOccurrence = { eventId: "e1", name: ORDER_CREATED, timestamp: "t", data: { orderId: "SO-1", total: 1, currency: null, customerName: "x", itemCount: 1, orderedAt: "2026-12-06" } };
    const crossed: EventOccurrence = { eventId: "e2", name: THRESHOLD_REACHED, timestamp: "t", data: { month: "2026-12", total: 2, threshold: 1, currency: null, orderId: "SO-1" } };
    for (const e of [order, crossed]) {
      const hint = nextStep(e);
      const named = [...new Set(hint.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])].filter((n) => !["order_ref", "group_by"].includes(n));
      expect(named.filter((n) => !tools.has(n)), hint).toEqual([]);
    }
    expect(nextStep(crossed)).toMatch(/only after the user agrees, call generate_sales_report with from and to = 2026-12/);
  });

  it("events/poll: null starts from now, then each new event comes exactly once", async () => {
    const start = await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor: null });
    expect(start.error).toBeUndefined();
    expect(start.result).toMatchObject({ events: [], truncated: false, hasMore: false });
    const cursor = start.result!.cursor as string;
    expect(cursor).toMatch(/^evt1\.\d+$/);

    const saved = await createOrder(b);
    const next = await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor });
    const events = next.result!.events as EventOccurrence[];
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toMatchObject({ orderId: saved.order_ref });
    expect(events[0]!.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/); // full precision

    const again = await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor: next.result!.cursor });
    expect(again.result!.events).toEqual([]);
  });

  it("events/poll applies minTotal, and refuses unknown filters, events and cursors", async () => {
    const start = (await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor: null })).result!.cursor;
    await createOrder(b); // a small order
    const big = await rpc(b.token, "events/poll", { name: ORDER_CREATED, arguments: { minTotal: 1_000_000 }, cursor: start });
    expect(big.result!.events).toEqual([]);
    expect((await rpc(b.token, "events/poll", { name: ORDER_CREATED, arguments: { orgId: a.orgId }, cursor: null })).error?.code).toBe(-32602);
    expect((await rpc(b.token, "events/poll", { name: "order.deleted", cursor: null })).error).toMatchObject({ code: -32023, data: { kind: "event" } });
    expect((await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor: "made-up" })).error?.code).toBe(-32602);
  });

  it("events/stream (push) is refused as Unsupported, naming the mode", async () => {
    const r = await rpc(a.token, "events/stream", { name: ORDER_CREATED, cursor: null });
    expect(r.error).toMatchObject({ code: -32026, data: { feature: "deliveryMode", value: "push" } });
  });

  it("events/subscribe refuses a non-https or private callback before contacting it", async () => {
    const secret = `whsec_${btoa("s".repeat(32))}`;
    for (const url of ["http://hooks.example.com/x", "https://127.0.0.1/x", "https://localhost/x"]) {
      const r = await rpc(a.token, "events/subscribe", { name: ORDER_CREATED, delivery: { mode: "webhook", url, secret }, cursor: null });
      expect(r.error?.code, url).toBe(-32602);
    }
    const noSecret = await rpc(a.token, "events/subscribe", { name: ORDER_CREATED, delivery: { mode: "webhook", url: "https://hooks.example.com/x", secret: "weak" }, cursor: null });
    expect(noSecret.error?.code).toBe(-32602);
    const push = await rpc(a.token, "events/subscribe", { name: ORDER_CREATED, delivery: { mode: "push", url: "https://hooks.example.com/x", secret }, cursor: null });
    expect(push.error).toMatchObject({ code: -32026 });
  });
});

describe("publishing: the consumer and the relay", () => {
  const deps = (hub: EventDeps["hubFor"]): EventDeps => ({ db: env.DB, databaseFor: (c) => databaseFor(env, c), hubFor: hub });
  const fakeHub = () => {
    const calls: Array<{ orgId: string; occurrence: EventOccurrence }> = [];
    const hub = { deliver: async (orgId: string, _r: string, occurrence: EventOccurrence): Promise<DeliveryReport> => { calls.push({ orgId, occurrence }); return { matched: 0, delivered: 0, duplicates: 0, removed: 0, failed: 0, retry: false }; }, giveUp: () => 0 };
    return { calls, hubFor: () => hub };
  };

  it("hands the event to its own company's hub, with a cursor, and marks it published", async () => {
    await createOrder(a);
    const event = (await outbox(a.orgId)).at(-1)!;
    const { calls, hubFor } = fakeHub();
    const message: EventMessage = { v: 1, envelope: { orgId: a.orgId, userId: a.user.userId, requestId: "t1" }, eventId: event.event_id };
    expect((await handleEventMessage(deps(hubFor), message)).kind).toBe("delivered");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ orgId: a.orgId, occurrence: { eventId: event.event_id, name: ORDER_CREATED, cursor: `evt1.${event.seq}` } });
    const [row] = await owner().query(`SELECT published_at FROM public.event_outbox WHERE event_id = $1`, [event.event_id]);
    expect(row!.published_at).not.toBeNull();
  });

  it("an envelope naming ANOTHER company can't pull this company's event", async () => {
    const event = (await outbox(a.orgId)).at(-1)!;
    const { calls, hubFor } = fakeHub();
    const stolen: EventMessage = { v: 1, envelope: { orgId: b.orgId, userId: b.user.userId, requestId: "t2" }, eventId: event.event_id };
    expect(await handleEventMessage(deps(hubFor), stolen)).toEqual({ kind: "dropped", reason: "no such event in this company" });
    expect(calls).toHaveLength(0);
    expect((await handleEventMessage(deps(hubFor), { v: 1, envelope: {}, eventId: "x" })).kind).toBe("dropped");
  });

  it("the cron relay re-sends events that were never published, as its service identity", async () => {
    await createOrder(b);
    const event = (await outbox(b.orgId)).at(-1)!;
    // Step 17 fix: the order's own event is still on its way through the real
    // events queue. If its consumer ran AFTER the UPDATE below, it marked the
    // event published again and the relay rightly found nothing (this test
    // failed about one full run in two on 7 Dec, with slow Neon connections).
    // So wait until that delivery is done, then fake the failed send.
    for (let i = 0; i < 50; i++) {
      const [row] = (await owner().query(`SELECT published_at FROM public.event_outbox WHERE event_id = $1`, [event.event_id])) as Array<{ published_at: string | null }>;
      if (row?.published_at) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    // As if the send after the commit had failed two minutes ago.
    await owner().query(`UPDATE public.event_outbox SET published_at = NULL, created_at = now() - interval '2 minutes' WHERE event_id = $1`, [event.event_id]);
    const sent: EventMessage[] = [];
    const queue = { sendBatch: async (msgs: Array<{ body: EventMessage }>) => { sent.push(...msgs.map((m) => m.body)); } } as unknown as Queue<EventMessage>;
    const result = await relayUnpublished({ db: env.DB, databaseFor: (c) => databaseFor(env, c) }, queue);
    const mine = sent.filter((m) => m.eventId === event.event_id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.envelope).toMatchObject({ orgId: b.orgId, userId: RELAY_IDENTITY });
    expect(result.resent).toBeGreaterThanOrEqual(1);
  });
});

describe("the EventHub: verified, once per subscription, receivers re-checked", () => {
  const secret = `whsec_${btoa("h".repeat(32))}`;
  const occurrence = (eventId: string): EventOccurrence => ({ eventId, name: ORDER_CREATED, timestamp: "2026-12-06T10:00:00.000000Z", data: { orderId: "SO-9", total: 900, currency: null, customerName: "City Mart", itemCount: 1, orderedAt: "2026-12-06" }, cursor: "evt1.9" });

  /** Runs `work` inside the company's hub with a stand-in network that echoes challenges and records events. */
  async function inHub<T>(orgId: string, work: (hub: EventHub, posts: Request[]) => Promise<T>): Promise<T> {
    const stub = eventHubFor(env.EVENT_HUB, { orgId });
    return runInDurableObject(stub, async (hub: EventHub) => {
      const posts: Request[] = [];
      hub.resolver = async () => ["93.184.215.14"];
      hub.fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const body = (await req.clone().json()) as { type?: string; challenge?: string };
        if (body.type === "verification") return Response.json({ challenge: body.challenge });
        posts.push(req);
        return new Response("ok");
      }) as typeof fetch;
      return work(hub, posts);
    });
  }

  it("subscribes after verification, and delivers a duplicate event only once, signed", async () => {
    await inHub(a.orgId, async (hub, posts) => {
      const sub = await hub.subscribe({ orgId: a.orgId, userId: a.user.userId, requestId: "t", name: ORDER_CREATED, args: {}, url: "https://hooks.example.com/a", secret });
      expect(sub).toMatchObject({ ok: true, id: expect.stringMatching(/^sub_/) });
      const eventId = crypto.randomUUID();
      const first = await hub.deliver(a.orgId, "t", occurrence(eventId));
      const second = await hub.deliver(a.orgId, "t", occurrence(eventId)); // the queue delivered it twice
      expect(first).toMatchObject({ matched: 1, delivered: 1, duplicates: 0 });
      expect(second).toMatchObject({ matched: 1, delivered: 0, duplicates: 1 });
      expect(posts).toHaveLength(1);
      const req = posts[0]!;
      const body = await req.text();
      expect(JSON.parse(body)).toMatchObject({ eventId, name: ORDER_CREATED, cursor: "evt1.9" });
      const id = req.headers.get("webhook-id")!;
      const ts = Number(req.headers.get("webhook-timestamp"));
      expect(req.headers.get("webhook-signature")).toBe(await signWebhook(parseSecret(secret)!, id, ts, body));
      expect(id).not.toContain(eventId);
    });
  });

  it("a person removed from the company gets no more events, and their subscriptions are dropped", async () => {
    const leaver = await signUp("Leaver");
    await env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)`).bind(crypto.randomUUID(), a.orgId, leaver.userId, Date.now()).run();
    await inHub(a.orgId, async (hub, posts) => {
      expect((await hub.subscribe({ orgId: a.orgId, userId: leaver.userId, requestId: "t", name: ORDER_CREATED, args: {}, url: "https://hooks.example.com/leaver", secret })).ok).toBe(true);
      await env.DB.prepare(`DELETE FROM member WHERE organizationId = ? AND userId = ?`).bind(a.orgId, leaver.userId).run();
      const report = await hub.deliver(a.orgId, "t", occurrence(crypto.randomUUID()));
      expect(report.removed).toBe(1);
      expect(posts.some((p) => p.url.includes("/leaver"))).toBe(false);
      expect(hub.subscriptionCount(leaver.userId)).toBe(0);
    });
  });

  it("a hub serves only its own company", async () => {
    await inHub(a.orgId, async (hub) => {
      await hub.subscriptionCount(); // the hub knows its company from its first call
      await expect(hub.deliver(b.orgId, "t", occurrence(crypto.randomUUID()))).rejects.toThrow(/another company/);
    });
  });

  it("refuses a callback that fails verification", async () => {
    const stub = eventHubFor(env.EVENT_HUB, { orgId: b.orgId });
    await runInDurableObject(stub, async (hub: EventHub) => {
      hub.resolver = async () => ["93.184.215.14"];
      hub.fetcher = (async () => Response.json({ challenge: "wrong" })) as typeof fetch;
      const r = await hub.subscribe({ orgId: b.orgId, userId: b.user.userId, requestId: "t", name: ORDER_CREATED, args: {}, url: "https://hooks.example.com/b", secret });
      expect(r).toMatchObject({ ok: false, kind: "callback", reason: "challenge_failed" });
      expect(hub.subscriptionCount()).toBe(0);
    });
  });
});

describe("prompt 6: the fallback tool, company isolation end to end, duplicates", () => {
  type Recent = { events: Array<{ event_id: string; name: string; data: Record<string, unknown> }>; next_cursor: string | null };
  const recent = async (c: Company, args: Record<string, unknown> = {}) => {
    const r = await c.client.callTool({ name: "list_recent_events", arguments: args });
    expect(r.isError, text(r)).toBeFalsy();
    return { text: text(r), ...(r.structuredContent as Recent) };
  };

  it("list_recent_events shows the caller's own events, newest first, and never another company's", async () => {
    const saved = await createOrder(a);
    const mine = await recent(a, { event: ORDER_CREATED, limit: 25 });
    // Step 18: on 9 Dec one full run returned an older order (SO-1220) first
    // here and the companies were dropped before anyone could look. If it
    // happens again, the message shows the outbox in seq order, with times.
    const seen = async () => JSON.stringify((await owner().query(`SELECT seq::text, name, data->>'orderId' AS order_ref, created_at FROM public.event_outbox WHERE org_id = $1 ORDER BY event_outbox.seq`, [a.orgId])));
    if (mine.events[0]?.data.orderId !== saved.order_ref) console.error("list_recent_events order:", JSON.stringify(mine.events.map((e) => e.data.orderId)), "outbox:", await seen());
    expect(mine.events[0]!.data).toMatchObject({ orderId: saved.order_ref, customerName: "City Mart" });
    expect(mine.text).toContain(`"City Mart"`); // the name is JSON-quoted, as data
    expect(mine.text).toContain(`Next: get_order with order_ref ${saved.order_ref}`);
    const ownIds = new Set((await outbox(a.orgId)).map((r) => r.event_id));
    expect(mine.events.every((e) => ownIds.has(e.event_id))).toBe(true);
    const theirs = await recent(b, { limit: 25 });
    expect(theirs.events.some((e) => ownIds.has(e.event_id))).toBe(false);
    expect(theirs.text).not.toContain(saved.order_ref);
  });

  it("list_recent_events pages back with its cursor, filters by event, and refuses a bad cursor", async () => {
    const first = await recent(a, { limit: 1 });
    expect(first.next_cursor).toMatch(/^evt1\.\d+$/);
    const second = await recent(a, { limit: 1, cursor: first.next_cursor });
    expect(second.events[0]!.event_id).not.toBe(first.events[0]!.event_id);
    expect((await recent(a, { event: THRESHOLD_REACHED, limit: 25 })).events.every((e) => e.name === THRESHOLD_REACHED)).toBe(true);
    const bad = await a.client.callTool({ name: "list_recent_events", arguments: { cursor: "not-ours" } });
    expect(bad.isError).toBe(true);
    // A forged cursor only moves around the caller's own events.
    const forged = await recent(b, { cursor: "evt1.999999999", limit: 25 });
    const ownB = new Set((await outbox(b.orgId)).map((r) => r.event_id));
    expect(forged.events.every((e) => ownB.has(e.event_id))).toBe(true);
  });

  it("an order in one company reaches only that company's subscriber, and a duplicate queue message is ignored", async () => {
    const secret = `whsec_${btoa("p".repeat(32))}`;
    // What each webhook POST carried, recorded inside the hub (a body can't leave its Durable Object).
    const posts: Array<{ path: string; eventId?: string }> = [];
    // Both companies' hubs get a subscriber and the same stand-in network.
    for (const c of [a, b]) {
      await runInDurableObject(eventHubFor(env.EVENT_HUB, { orgId: c.orgId }), async (hub: EventHub) => {
        hub.resolver = async () => ["93.184.215.14"];
        hub.fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const req = new Request(input, init);
          const body = (await req.clone().json()) as { type?: string; challenge?: string };
          if (body.type === "verification") return Response.json({ challenge: body.challenge });
          posts.push({ path: new URL(req.url).pathname, eventId: (body as { eventId?: string }).eventId });
          return new Response("ok");
        }) as typeof fetch;
        const sub = await hub.subscribe({ orgId: c.orgId, userId: c.user.userId, requestId: "p6", name: ORDER_CREATED, args: {}, url: `https://hooks.example.com/p6-${c === a ? "a" : "b"}`, secret });
        expect(sub.ok).toBe(true);
      });
    }
    await createOrder(a);
    const event = (await outbox(a.orgId)).at(-1)!;
    // The real path: the consumer reads the event in its company and calls that company's hub.
    const deps: EventDeps = { db: env.DB, databaseFor: (c) => databaseFor(env, c), hubFor: (orgId) => eventHubFor(env.EVENT_HUB, { orgId }) };
    const message: EventMessage = { v: 1, envelope: { orgId: a.orgId, userId: a.user.userId, requestId: "p6" }, eventId: event.event_id };
    // The local queue may already have run the consumer once in the background
    // (create_order published the message): our two calls are then the 2nd and
    // 3rd copies. Either way the subscriber must get the event exactly once.
    await handleEventMessage(deps, message);
    const again = await handleEventMessage(deps, message); // a duplicate queue message
    expect(again).toMatchObject({ kind: "delivered", report: { delivered: 0 } });
    expect((again as { report: DeliveryReport }).report.duplicates).toBeGreaterThanOrEqual(1);
    const forThis = posts.filter((p) => p.eventId === event.event_id).map((p) => p.path);
    expect(forThis.filter((path) => path.startsWith("/p6-"))).toEqual(["/p6-a"]); // once, and never to company B
  });
});

describe("step 18: event order is numeric, across a digit boundary", () => {
  // Found on 9 Dec: the queries selected `seq::text AS seq` and then said
  // ORDER BY seq, which Postgres reads as the TEXT output column, so "98" sorted
  // after "106". Two events whose seq have different digit counts (10 and 11)
  // pin it down whatever the identity counter has reached on the test branch.
  // Written as the owner with OVERRIDING SYSTEM VALUE, already published (so
  // the relay ignores them), in company B, last in the file.
  it("list_recent_events and events/poll put a 10-digit seq before an 11-digit one", async () => {
    const start = await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor: null });
    const cursor = start.result!.cursor as string;
    const payload = (orderId: string) => ({ orderId, total: 100, currency: null, customerName: "City Mart", itemCount: 1, orderedAt: new Date().toISOString().slice(0, 10) });
    for (const [seq, orderId] of [["9999999998", "SO-DIGITS-10"], ["10000000001", "SO-DIGITS-11"]] as const) {
      await owner().query(
        `INSERT INTO public.event_outbox (org_id, seq, name, data, caused_by, published_at) OVERRIDING SYSTEM VALUE VALUES ($1, $2::bigint, 'order.created', $3::jsonb, $4, now())`,
        [b.orgId, seq, JSON.stringify(payload(orderId)), b.user.userId],
      );
    }
    // Newest first: the 11-digit seq.
    const recentFirst = await b.client.callTool({ name: "list_recent_events", arguments: { event: ORDER_CREATED, limit: 2 } });
    const listed = (recentFirst.structuredContent as { events: Array<{ data: { orderId: string } }> }).events.map((e) => e.data.orderId);
    expect(listed).toEqual(["SO-DIGITS-11", "SO-DIGITS-10"]);
    // Oldest first, one at a time: nothing skipped, nothing twice.
    const first = await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor, maxEvents: 1 });
    expect((first.result!.events as EventOccurrence[]).map((e) => e.data.orderId)).toEqual(["SO-DIGITS-10"]);
    const second = await rpc(b.token, "events/poll", { name: ORDER_CREATED, cursor: first.result!.cursor, maxEvents: 1 });
    expect((second.result!.events as EventOccurrence[]).map((e) => e.data.orderId)).toEqual(["SO-DIGITS-11"]);
  });
});
