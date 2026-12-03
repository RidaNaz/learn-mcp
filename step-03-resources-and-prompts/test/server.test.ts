import { env, exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
import { buildBadServer } from "../src/bad-tool";
import { buildServer } from "../src/server";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

type ElicitAnswer = {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, string | number | boolean | string[]>;
};

/**
 * A real MCP client whose HTTP calls go straight into our Worker.
 *
 * Without `answerForm` it speaks the 2025 protocol (the SDK's default) and
 * can't show forms. With `answerForm` it speaks 2026-07-28, declares
 * form-mode elicitation on every request, and answers each confirmation
 * form the way a user would.
 */
async function connect(answerForm?: () => ElicitAnswer): Promise<Client> {
  const client = new Client(
    { name: "step-02-test", version: "1.0.0" },
    answerForm
      ? { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: { pin: "2026-07-28" } } }
      : undefined,
  );
  if (answerForm) client.setRequestHandler("elicitation/create", async () => answerForm());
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

    const del = await client.callTool({ name: "delete_note", arguments: { id: created.id, confirm: true } });
    expect(data<{ deleted: boolean }>(del).deleted).toBe(true);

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

describe("delete_note always asks the user first", () => {
  const exists = async (id: string) => (await env.NOTES.get(`note:${id}`)) !== null;

  it("fallback (no elicitation): the first call deletes nothing and asks for confirmation", async () => {
    const client = await connect();
    const { id } = await createNote(client, { title: "Keep me", body: "x", customer: "Karachi Foods" });

    const first = await client.callTool({ name: "delete_note", arguments: { id } });
    expect(first.isError).toBeFalsy();
    expect(data(first)).toMatchObject({ deleted: false, needsConfirmation: true, title: "Keep me" });
    expect(text(first)).toContain("ask them to confirm");
    expect(await exists(id)).toBe(true);

    const second = await client.callTool({ name: "delete_note", arguments: { id, confirm: true } });
    expect(data(second)).toMatchObject({ deleted: true, id });
    expect(await exists(id)).toBe(false);
  });

  it("elicitation: the user sees a form and accepting it deletes the note", async () => {
    let shown = 0;
    const client = await connect(() => {
      shown++;
      return { action: "accept", content: { confirm: true } };
    });
    const { id } = await createNote(client, { title: "Old note", body: "x" });

    const r = await client.callTool({ name: "delete_note", arguments: { id } });
    expect(shown).toBe(1);
    expect(data(r)).toMatchObject({ deleted: true, id });
    expect(await exists(id)).toBe(false);
  });

  it("elicitation: declining the form deletes nothing, even if the model passed confirm: true", async () => {
    const client = await connect(() => ({ action: "decline" }));
    const { id } = await createNote(client, { title: "Important", body: "x" });

    const r = await client.callTool({ name: "delete_note", arguments: { id, confirm: true } });
    expect(data(r)).toMatchObject({ deleted: false, cancelled: true });
    expect(await exists(id)).toBe(true);
  });

  it("elicitation: accepting with the box unticked deletes nothing", async () => {
    const client = await connect(() => ({ action: "accept", content: { confirm: false } }));
    const { id } = await createNote(client, { title: "Unsure", body: "x" });

    const r = await client.callTool({ name: "delete_note", arguments: { id } });
    expect(data(r)).toMatchObject({ deleted: false, cancelled: true });
    expect(await exists(id)).toBe(true);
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

describe("step 03: notes as resources", () => {
  it("lists each note as a note://{id} resource and offers the template", async () => {
    const client = await connect();
    const a = await createNote(client, { title: "Karachi call", body: "price list Friday", customer: "Karachi Foods", tags: ["call"] });
    const b = await createNote(client, { title: "Lahore complaint", body: "late delivery", tags: ["complaint"] });

    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([`note://${a.id}`, `note://${b.id}`].sort());
    const karachi = resources.find((r) => r.uri === `note://${a.id}`)!;
    expect(karachi.name).toBe("Karachi call");
    expect(karachi.description).toContain("Karachi Foods");
    expect(karachi.mimeType).toBe("text/markdown");

    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("reads a note's text through resources/read", async () => {
    const client = await connect();
    const { id } = await createNote(client, { title: "Karachi call", body: "Ali wants a price list on Friday.", customer: "Karachi Foods" });
    const { contents } = await client.readResource({ uri: `note://${id}` });
    const first = contents[0] as { uri: string; mimeType?: string; text?: string };
    expect(first.uri).toBe(`note://${id}`);
    expect(first.mimeType).toBe("text/markdown");
    expect(first.text).toContain("# Karachi call");
    expect(first.text).toContain("**Customer:** Karachi Foods");
    expect(first.text).toContain("Ali wants a price list on Friday.");
  });

  it("refuses an unknown or malformed note URI", async () => {
    const client = await connect();
    await expect(client.readResource({ uri: "note://n_000000000000" })).rejects.toThrow();
    await expect(client.readResource({ uri: "note://../../secret" })).rejects.toThrow();
  });

  it("drops a deleted note from the resource list", async () => {
    const client = await connect();
    const { id } = await createNote(client, { title: "Temp", body: "x" });
    await client.callTool({ name: "delete_note", arguments: { id, confirm: true } });
    const { resources } = await client.listResources();
    expect(resources).toHaveLength(0);
  });

  it("signals a list change when a note is created or deleted, not when one is read", async () => {
    let changes = 0;
    const server = buildServer(env.NOTES, () => changes++);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "notify-test", version: "1.0.0" });
    await client.connect(clientSide);

    const { id } = await createNote(client, { title: "Watch me", body: "x" });
    expect(changes).toBe(1);
    await client.callTool({ name: "get_note", arguments: { id } });
    await client.callTool({ name: "list_notes", arguments: {} });
    expect(changes).toBe(1);
    await client.callTool({ name: "delete_note", arguments: { id, confirm: true } });
    expect(changes).toBe(2);
  });
});

describe("step 03: the summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const client = await connect();
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(["summarize_notes"]);
    const tagArg = prompts[0]!.arguments?.find((a) => a.name === "tag");
    expect(tagArg?.required).toBeFalsy();
  });

  it("builds a message that points the model at the notes tools and resources", async () => {
    const client = await connect();
    const all = await client.getPrompt({ name: "summarize_notes", arguments: {} });
    const text = (all.messages[0]!.content as { text: string }).text;
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
    expect(text).not.toContain("tagged");

    const complaints = await client.getPrompt({ name: "summarize_notes", arguments: { tag: "complaint" } });
    expect((complaints.messages[0]!.content as { text: string }).text).toContain('tag "complaint"');
  });

  it("rejects a tag that isn't one of the note tags", async () => {
    const client = await connect();
    await expect(client.getPrompt({ name: "summarize_notes", arguments: { tag: "urgent" } })).rejects.toThrow();
  });
});
