import { exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";

const MCP_URL = "http://localhost/mcp";

/** A real MCP client whose HTTP calls go straight into our Worker. */
async function connect(): Promise<Client> {
  const client = new Client({ name: "step-01-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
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

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  return first?.text ?? "";
}

describe("step 01 server", () => {
  it("lists greet and get_time with read-only annotations", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_time", "greet"]);
    for (const tool of tools) {
      // The Anthropic Directory requires title, readOnlyHint and destructiveHint on every tool.
      expect(tool.annotations?.title).toBeTruthy();
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });

  it("greets by name", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "greet", arguments: { name: "Ayesha" } });
    expect(text(result)).toBe("Hello, Ayesha! Welcome to Stockroom.");
    expect(result.structuredContent).toEqual({ greeting: "Hello, Ayesha! Welcome to Stockroom." });
  });

  it("rejects an empty name", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "greet", arguments: { name: "" } });
    expect(result.isError).toBe(true);
  });

  it("returns the time in a given zone and a recoverable error for a bad one", async () => {
    const client = await connect();
    const ok = await client.callTool({ name: "get_time", arguments: { timezone: "Asia/Karachi" } });
    expect(ok.isError).toBeFalsy();
    expect((ok.structuredContent as { timezone: string }).timezone).toBe("Asia/Karachi");

    const utc = await client.callTool({ name: "get_time", arguments: {} });
    expect((utc.structuredContent as { timezone: string }).timezone).toBe("UTC");

    const bad = await client.callTool({ name: "get_time", arguments: { timezone: "Mars/Olympus" } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("not a valid IANA time zone");
  });

  it("keeps no state between requests: 20 concurrent greets each get their own name", async () => {
    const client = await connect();
    const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);
    const results = await Promise.all(
      names.map((name) => client.callTool({ name: "greet", arguments: { name } })),
    );
    results.forEach((result, i) => {
      expect(text(result)).toBe(`Hello, ${names[i]}! Welcome to Stockroom.`);
    });
  });

  it("answers 404 off the /mcp route", async () => {
    const res = await exports.default.fetch(new Request("http://localhost/nope"));
    expect(res.status).toBe(404);
  });
});
