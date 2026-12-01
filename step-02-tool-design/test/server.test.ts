import { env, exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
import { buildBadServer } from "../src/bad-tool";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

/** A real MCP client whose HTTP calls go straight into our Worker. */
async function connect(): Promise<Client> {
  const client = new Client({ name: "step-02-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    // A real client always sends Host; the handler checks it (DNS-rebinding protection).
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("host", "localhost");
      return exports.default.fetch(request);
    },
  });
  await client.connect(transport);
  return client;
}

const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
const data = <T>(r: ToolResult) => r.structuredContent as T;

async function createNote(client: Client, args: Record<string, unknown>) {
  const r = await client.callTool({ name: "create_note", arguments: args });
  expect(r.isError).toBeFalsy();
  return data<{ id: string; title: string; tags: string[] }>(r);
}

beforeEach(async () => {
  // Each test starts with an empty KV namespace.
  const { keys } = await env.NOTES.list();
  await Promise.all(keys.map((k) => env.NOTES.delete(k.name)));
});

describe("notes tools: design", () => {
  it("lists exactly the four notes tools, each with title, readOnlyHint and destructiveHint", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const t of tools) {
      expect(t.description?.length).toBeGreaterThan(40);
      expect(t.annotations?.title).toBeTruthy();
      expect(typeof t.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof t.annotations?.destructiveHint).toBe("boolean");
    }
    expect(byName.list_notes!.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_note!.annotations?.readOnlyHint).toBe(true);
    expect(byName.delete_note!.annotations?.destructiveHint).toBe(true);
    expect(byName.create_note!.annotations?.destructiveHint).toBe(false);
  });
});

describe("notes tools: behaviour", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const client = await connect();
    const created = await createNote(client, {
      title: "Price list for Karachi Foods",
      body: "Called Ali at Karachi Foods, wants a price list on Friday.",
      customer: "Karachi Foods",
      tags: ["call", "pricing"],
    });
    expect(created.id).toMatch(/^n_[a-f0-9]{12}$/);

    const got = await client.callTool({ name: "get_note", arguments: { id: created.id } });
    expect(data<{ body: string }>(got).body).toContain("price list on Friday");

    const listed = await client.callTool({ name: "list_notes", arguments: {} });
    expect(data<{ notes: Array<{ id: string }> }>(listed).notes.map((n) => n.id)).toEqual([created.id]);

    const del = await client.callTool({ name: "delete_note", arguments: { id: created.id } });
    expect(data(del)).toEqual({ deleted: true, id: created.id });

    const after = await client.callTool({ name: "list_notes", arguments: {} });
    expect(data<{ notes: unknown[] }>(after).notes).toHaveLength(0);
  });

  it("filters by tag and pages with a cursor", async () => {
    const client = await connect();
    for (let i = 0; i < 3; i++) await createNote(client, { title: `Call ${i}`, body: "x", tags: ["call"] });
    await createNote(client, { title: "Complaint", body: "late delivery", tags: ["complaint"] });

    const complaints = await client.callTool({ name: "list_notes", arguments: { tag: "complaint" } });
    expect(data<{ notes: Array<{ title: string }> }>(complaints).notes.map((n) => n.title)).toEqual(["Complaint"]);

    const page1 = data<{ notes: unknown[]; nextCursor?: string }>(
      await client.callTool({ name: "list_notes", arguments: { limit: 2 } }),
    );
    expect(page1.notes).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = data<{ notes: unknown[]; nextCursor?: string }>(
      await client.callTool({ name: "list_notes", arguments: { limit: 2, cursor: page1.nextCursor } }),
    );
    expect(page2.notes).toHaveLength(2);
    expect(page2.nextCursor).toBeUndefined();
  });

  it("keeps notes in KV, not memory: a second client (another 'copy') sees the note", async () => {
    const a = await connect();
    const created = await createNote(a, { title: "Shared", body: "stored in KV" });
    const b = await connect();
    const got = await b.callTool({ name: "get_note", arguments: { id: created.id } });
    expect(got.isError).toBeFalsy();
    expect(await env.NOTES.get(`note:${created.id}`)).not.toBeNull();
  });
});

describe("notes tools: recoverable errors", () => {
  it("explains a missing note instead of throwing", async () => {
    const client = await connect();
    for (const name of ["get_note", "delete_note"]) {
      const r = await client.callTool({ name, arguments: { id: "n_000000000000" } });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("Call list_notes");
    }
  });

  it("rejects invalid input before touching KV", async () => {
    const client = await connect();
    const bad = [
      { name: "get_note", arguments: { id: "42" } },
      { name: "create_note", arguments: { title: "", body: "x" } },
      { name: "create_note", arguments: { title: "t", body: "x".repeat(2001) } },
      { name: "create_note", arguments: { title: "t", body: "x", tags: ["urgent!!"] } },
      { name: "list_notes", arguments: { limit: 500 } },
    ];
    for (const call of bad) {
      const r = await client.callTool(call);
      expect(r.isError, JSON.stringify(call)).toBe(true);
    }
    expect((await env.NOTES.list()).keys).toHaveLength(0);
  });
});

describe("the deliberately bad tool (comparison only)", () => {
  it("is not on the deployed server", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain("data");
  });

  it("accepts junk and gives the model nothing to work with", async () => {
    const server = buildBadServer();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "bad-test", version: "1.0.0" });
    await client.connect(clientSide);

    const { tools } = await client.listTools();
    expect(tools[0]!.description).toBeUndefined();
    expect(tools[0]!.annotations).toBeUndefined();

    // An empty "save" is accepted and returns no ID.
    const saved = await client.callTool({ name: "data", arguments: { action: "save", payload: {} } });
    expect(text(saved)).toBe("ok 2");

    // A typo gives an opaque error with no hint of the valid actions.
    const typo = await client.callTool({ name: "data", arguments: { action: "delete", payload: 1 } });
    expect(typo.isError).toBe(true);
    expect(text(typo)).not.toMatch(/save|get|remove/);
  });
});
