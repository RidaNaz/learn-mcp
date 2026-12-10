/**
 * Step 17: custom spans for Workers traces (OBSERVABILITY.md).
 *
 * With `observability.traces` on in wrangler.jsonc, Cloudflare traces every
 * request on its own: the fetch, queue and scheduled handlers, Durable Object
 * calls and KV. It cannot see inside our code, so these spans mark the slow
 * or risky parts by name: each tool call, each database transaction, each
 * queue send, each Workflow call and each Workers AI embedding. They nest
 * under the request's own span, so a trace reads
 *   POST /mcp > mcp.tool list_orders > db.transaction
 *
 * Attributes are the same safe fields as the logs (src/log.ts): ids, names,
 * outcomes, counts and timings. Never inputs, rows, tokens or SQL.
 */
import { tracing } from "cloudflare:workers";

export type SpanAttributes = Record<string, string | number | boolean | undefined>;

/** What kind of failure an error is, without its message (messages can quote data). */
export function errorType(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  // A Postgres error keeps its SQLSTATE (e.g. 42501 = permission denied by row-level security).
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return `pg_${code}`;
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Runs `work` inside a span called `name`. The span ends when `work` settles,
 * with `outcome` ok or error (and `error.type`).
 *
 * Only a TRACED request gets spans. Locally (wrangler dev, Vitest) nothing is
 * traced (`isTraced` is false, the ids are all zeros), and calling enterSpan
 * there anyway made the step 15 event tests fail about one run in three
 * (7 Dec: 4/4 passes with spans off, 1 failure in 2 to 3 runs with them on),
 * so an untraced request just runs the work, exactly as before step 17.
 */
export async function inSpan<T>(name: string, attributes: SpanAttributes, work: () => Promise<T>): Promise<T> {
  if (typeof tracing?.enterSpan !== "function" || !isTraced()) return work();
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      const result = await work();
      span.setAttribute("outcome", "ok");
      return result;
    } catch (error) {
      span.setAttributes({ outcome: "error", "error.type": errorType(error) });
      throw error;
    }
  });
}

/** The current trace's id, so a log line can be found next to its trace (undefined outside a traced request). */
export function currentTraceId(): string | undefined {
  try {
    const id = tracing?.getActiveSpan?.()?.spanContext().traceId;
    return id && /[1-9a-f]/.test(id) ? id : undefined; // all zeros = no trace
  } catch {
    return undefined;
  }
}

/** Is this request being traced? (False locally, where there is no trace to add to.) */
function isTraced(): boolean {
  try {
    return tracing?.getActiveSpan?.()?.isTraced === true;
  } catch {
    return false;
  }
}

/**
 * The embedder with a span around each call (Workers AI, bge-m3: the slowest
 * step of a search). Wrapped here, not in embed.ts, because the Node scripts
 * import embed.ts and have no `cloudflare:workers`.
 */
export function tracedEmbedder<E extends { readonly model: string; embed(texts: string[]): Promise<number[][]> }>(embedder: E): E {
  return { ...embedder, model: embedder.model, embed: (texts: string[]) => inSpan("ai.embed", { model: embedder.model, texts: texts.length }, () => embedder.embed(texts)) };
}
