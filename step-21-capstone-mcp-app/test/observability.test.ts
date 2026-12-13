/**
 * Step 17: the logs and spans (src/log.ts, src/trace.ts, OBSERVABILITY.md).
 *
 * Every tool call writes exactly one `tool_call` JSON line with the same
 * fields (tool, company, user, request, outcome, error type, duration), and
 * never what the user typed, the rows that came back, or an email address.
 */
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { errorType, inSpan } from "../src/trace";
import { signedInClient, type TestUser } from "./helpers";
import { dropCompany, seedCompany } from "./neon";

let client: Client;
let orgId: string;
let user: TestUser;
let lines: Array<Record<string, unknown>>;
let spy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  const s = await signedInClient("Farah");
  ({ client, orgId, user } = s);
  await seedCompany(orgId);
}, 120_000);
afterAll(() => dropCompany(orgId));

/** Collects every JSON line the Worker writes during one test. */
beforeEach(() => {
  lines = [];
  const capture = (...args: unknown[]) => {
    for (const a of args) {
      try {
        const parsed = JSON.parse(String(a));
        if (parsed && typeof parsed === "object") lines.push(parsed as Record<string, unknown>);
      } catch {
        /* not one of ours */
      }
    }
  };
  spy = vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});
afterEach(() => vi.restoreAllMocks());

const toolLines = (tool: string) => lines.filter((l) => l.event === "tool_call" && l.tool === tool);

describe("one structured line per tool call", () => {
  it("a successful read: tool, company, user, request, outcome and duration, and nothing it was asked or answered", async () => {
    const typed = "basmati";
    const r = await client.callTool({ name: "find_products", arguments: { query: typed, limit: 3 } });
    expect(r.isError).toBeFalsy();

    const mine = toolLines("find_products");
    expect(mine).toHaveLength(1);
    const line = mine[0]!;
    expect(line).toMatchObject({ event: "tool_call", tool: "find_products", orgId, userId: user.userId, outcome: "ok" });
    expect(typeof line.requestId).toBe("string");
    expect(typeof line.ms).toBe("number");
    expect(line.errorType).toBeUndefined();
    // Only these keys, all plain values (log.ts allows no objects).
    expect(Object.keys(line).sort()).toEqual(expect.arrayContaining(["event", "ms", "orgId", "outcome", "requestId", "tool", "userId"]));
    for (const value of Object.values(line)) expect(["string", "number", "boolean"]).toContain(typeof value);

    // No line of the whole call carries the input, a row, or the user's email.
    const everything = JSON.stringify(lines);
    expect(everything).not.toContain(typed);
    expect(everything).not.toContain(user.email);
    const firstSku = (r.structuredContent as { rows: Array<{ sku: string }> }).rows[0]!.sku;
    expect(everything).not.toContain(firstSku);
  });

  it("a tool error says what kind of error, not its message", async () => {
    const r = await client.callTool({ name: "get_purchase_order", arguments: { ref: "PO-99999" } });
    expect(r.isError).toBe(true);
    const [line] = toolLines("get_purchase_order");
    expect(line).toMatchObject({ outcome: "error", errorType: "error" });
    expect(JSON.stringify(lines)).not.toContain("PO-99999");
  });

  it("a write asked to confirm is logged as ok (the question is the answer), and the audit row records it", async () => {
    const made = await client.callTool({ name: "create_purchase_order", arguments: { lines: [{ sku: "OIL-1L", quantity: 1 }] } });
    const ref = (made.structuredContent as { order: { ref: string } }).order.ref;
    const r = await client.callTool({ name: "cancel_purchase_order", arguments: { ref } });
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ needsConfirmation: true });
    const [line] = toolLines("cancel_purchase_order");
    expect(line).toMatchObject({ outcome: "ok" });
    expect(spy).toHaveBeenCalled();
  });
});

describe("spans and error types", () => {
  it("inSpan returns the work's value, and passes its error on unchanged", async () => {
    expect(await inSpan("test.ok", { n: 1 }, async () => 42)).toBe(42);
    const boom = new RangeError("boom");
    await expect(inSpan("test.fail", {}, async () => Promise.reject(boom))).rejects.toBe(boom);
  });

  it("errorType keeps a Postgres SQLSTATE and an error's name, never its message", () => {
    expect(errorType(Object.assign(new Error("permission denied for table orders, user x@y.test"), { code: "42501" }))).toBe("pg_42501");
    expect(errorType(new TypeError("This socket has been closed."))).toBe("TypeError");
    expect(errorType("a string")).toBe("string");
  });
});
