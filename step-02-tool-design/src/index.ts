import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "./server";

// Created once, when the Worker starts. For every request the handler calls
// the factory, which builds a fresh McpServer. The only thing shared between
// requests is the NOTES KV namespace, which lives outside the Worker.
const mcpHandler = createMcpHandler(() => buildServer(env.NOTES), { route: "/mcp" });

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    if (url.pathname === "/") {
      return new Response("Stockroom MCP server (step 02: account notes). Connect your MCP client to /mcp.\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
