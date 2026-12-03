import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "./server";

// Created once, when the Worker starts. For every request the handler calls
// the factory, which builds a fresh McpServer. The only thing shared between
// requests is the NOTES KV namespace, which lives outside the Worker.
//
// After a note is created or deleted, the server calls notify.resourcesChanged().
// That notice goes out on the handler's in-process event bus, so it reaches
// only clients holding an open subscriptions/listen stream on THIS Worker
// isolate. Another isolate, or a client that isn't listening, never hears it.
// That's fine for notes: clients re-read resources/list when they need it.
// A notice that must reach everyone would need a shared bus (a Durable Object,
// step 11 / Events in step 15).
const mcpHandler = createMcpHandler(
  () => buildServer(env.NOTES, () => mcpHandler.notify.resourcesChanged()),
  { route: "/mcp" },
);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    if (url.pathname === "/") {
      return new Response(
        "Stockroom MCP server (step 03: notes as tools, resources and a prompt). Connect your MCP client to /mcp.\n",
        { headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
