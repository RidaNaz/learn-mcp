/**
 * The Events extension's protocol methods (step 15), registered on each
 * request's server like step 14's tasks/*:
 *
 *   events/list         the two event types and their schemas
 *   events/poll         events after a cursor, read from this company's outbox
 *   events/subscribe    create or refresh a webhook subscription (EventHub)
 *   events/unsubscribe  remove one
 *   events/stream       push: not offered (Unsupported), see events.ts
 *
 * Every method runs for the verified caller of THIS request: the company and
 * the person come from the token (TenantContext), never from params. A poll
 * reads with row-level security; a subscription's id includes the company and
 * the person, so nobody can refresh or remove anyone else's.
 *
 * Error codes are the spec's provisional ones (SEP-3415). ChatGPT's page uses
 * -32015 for a failed callback; we follow the spec (-32027), see NOTES.md.
 */
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { EVENTS_EXTENSION_ID, eventDescriptors, isEventName, parseArgs, type EventName } from "./events";
import { MAX_EVENTS_PER_READ, fromCursor, type ReadResult } from "./outbox";
import type { SubscribeInput, SubscribeResult, UnsubscribeInput } from "./event-hub";

export const EVENT_ERRORS = {
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const;

/** How long a client should wait between polls when nothing is waiting. */
export const NEXT_POLL_MS = 30_000;

/** What the methods need from server.ts, for this request's verified caller. */
export interface EventBackend {
  poll(options: { name: EventName; afterSeq: string | null; notBefore?: Date; minTotal?: number; limit: number }): Promise<ReadResult>;
  subscribe(input: Omit<SubscribeInput, "orgId" | "userId" | "requestId">): Promise<SubscribeResult>;
  unsubscribe(input: Omit<UnsubscribeInput, "orgId" | "userId">): Promise<boolean>;
}

const nameParam = z.string().min(1).max(100);
const argsParam = z.record(z.string(), z.unknown()).optional();
const cursorParam = z.string().max(100).nullable().optional();

const pollParams = z.object({ name: nameParam, arguments: argsParam, cursor: cursorParam, maxAgeMs: z.number().int().min(0).optional(), maxEvents: z.number().int().min(1).max(1000).optional() }).passthrough();
const subscribeParams = z
  .object({
    name: nameParam,
    arguments: argsParam,
    delivery: z.object({ mode: z.string().max(20), url: z.string().max(2048), secret: z.string().max(200).optional() }).passthrough(),
    cursor: cursorParam,
    maxAgeMs: z.number().int().min(0).optional(),
    ttlMs: z.number().int().min(0).nullable().optional(),
  })
  .passthrough();
const unsubscribeParams = z.object({ name: nameParam, arguments: argsParam, delivery: z.object({ url: z.string().max(2048) }).passthrough() }).passthrough();
const streamParams = z.object({ name: nameParam }).passthrough();
const listParams = z.object({ cursor: z.string().max(100).optional() }).passthrough().optional();

const invalid = (message: string, data?: Record<string, unknown>) => new ProtocolError(ProtocolErrorCode.InvalidParams, message, data);

/** The event name and its checked arguments, or the spec's error. */
function eventAndArgs(name: string, args: unknown): { name: EventName; args: Record<string, unknown> } {
  if (!isEventName(name)) throw new ProtocolError(EVENT_ERRORS.NotFound, `Unknown event '${name}'. Call events/list for the events this server offers.`, { kind: "event" });
  const parsed = parseArgs(name, args);
  if (!parsed.success) throw invalid(`Invalid arguments for ${name}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  return { name, args: parsed.data as Record<string, unknown> };
}

/** Advertises the extension and registers the events/* methods on this request's server. */
export function attachEvents(mcp: McpServer, backend: () => EventBackend): void {
  const server = mcp.server;
  // The spec's key, plus the plain `events` key that ChatGPT's documentation
  // shows (it reads that one). Both say the same thing. The SDK's capability
  // type doesn't know `events` yet, hence the cast.
  server.registerCapabilities({ extensions: { [EVENTS_EXTENSION_ID]: {} }, events: {} } as unknown as Parameters<typeof server.registerCapabilities>[0]);

  server.setRequestHandler("events/list", { params: listParams }, async () => ({ resultType: "complete", events: eventDescriptors() }));

  server.setRequestHandler("events/poll", { params: pollParams }, async (params) => {
    const { name, args } = eventAndArgs(params.name, params.arguments);
    let afterSeq: string | null = null;
    if (params.cursor) {
      afterSeq = fromCursor(params.cursor);
      if (afterSeq === null) throw invalid("That cursor isn't one this server made. Poll with cursor: null to start from now.");
    }
    // maxAgeMs: start from whichever is later, the cursor or now - maxAgeMs; ignored without a cursor.
    const notBefore = afterSeq !== null && params.maxAgeMs !== undefined ? new Date(Date.now() - params.maxAgeMs) : undefined;
    const limit = Math.min(params.maxEvents ?? MAX_EVENTS_PER_READ, MAX_EVENTS_PER_READ);
    const result = await backend().poll({ name, afterSeq, notBefore, minTotal: typeof args.minTotal === "number" ? args.minTotal : undefined, limit });
    return { resultType: "complete", events: result.events, cursor: result.cursor, truncated: false, hasMore: result.hasMore, nextPollMs: result.hasMore ? 0 : NEXT_POLL_MS };
  });

  server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params) => {
    const { name, args } = eventAndArgs(params.name, params.arguments);
    if (params.delivery.mode !== "webhook") {
      throw new ProtocolError(EVENT_ERRORS.Unsupported, `Delivery mode '${params.delivery.mode}' isn't offered by events/subscribe. Use webhook here, or events/poll.`, { feature: "deliveryMode", value: params.delivery.mode });
    }
    if (!params.delivery.secret) throw invalid("delivery.secret is required: 'whsec_' followed by base64 of 24 to 64 random bytes.");
    const result = await backend().subscribe({ name, args, url: params.delivery.url, secret: params.delivery.secret, ttlMs: params.ttlMs });
    if (result.ok) return { resultType: "complete", id: result.id, refreshBefore: result.refreshBefore, cursor: null, truncated: false };
    if (result.kind === "invalid") throw invalid(result.message);
    if (result.kind === "limit") throw new ProtocolError(EVENT_ERRORS.ResourceExhausted, result.message, { limit: "subscriptions", max: result.limit });
    throw new ProtocolError(EVENT_ERRORS.CallbackEndpointError, result.message, { reason: result.reason });
  });

  server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params) => {
    const { name, args } = eventAndArgs(params.name, params.arguments);
    await backend().unsubscribe({ name, args, url: params.delivery.url });
    return {}; // the same answer whether or not it existed, so nothing is revealed
  });

  server.setRequestHandler("events/stream", { params: streamParams }, async () => {
    throw new ProtocolError(EVENT_ERRORS.Unsupported, "Push delivery (events/stream) isn't offered by this server. Use events/poll, or events/subscribe with a webhook.", { feature: "deliveryMode", value: "push" });
  });
}
