import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "./server";

// Created once, when the Worker starts. The handler itself holds no request
// data: for every request it calls the factory (buildServer), which makes a
// fresh McpServer just for that request.
const mcpHandler = createMcpHandler(() => buildServer(), { route: "/mcp" });

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    if (url.pathname === "/") {
      return new Response("Stockroom MCP server (step 01). Connect your MCP client to /mcp.\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
