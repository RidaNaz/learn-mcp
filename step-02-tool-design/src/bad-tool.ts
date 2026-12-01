import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * A DELIBERATELY BAD version of create_note, kept only for comparison
 * (see DESIGN.md). It is never registered on the deployed server; the tests
 * build it on its own to show what it lets through.
 *
 * What is wrong with it:
 * - a vague name ("data") that says nothing about notes;
 * - no title or description, so the model has to guess when to use it;
 * - one loose `action` string that mixes reading, writing and deleting;
 * - a schema that accepts any shape and any length;
 * - no annotations, so the host can't tell it may delete data;
 * - errors are thrown as opaque failures instead of explained.
 */
export function buildBadServer(): McpServer {
  const server = new McpServer({ name: "bad-notes-demo", version: "0.0.1" });

  server.registerTool(
    "data",
    {
      inputSchema: z.object({ action: z.string(), payload: z.any() }),
    },
    async ({ action, payload }) => {
      if (action !== "save" && action !== "get" && action !== "remove") {
        throw new Error("bad action");
      }
      // Pretends to work and returns no ID, so the model can't refer to what it made.
      return { content: [{ type: "text", text: `ok ${JSON.stringify(payload).length}` }] };
    },
  );

  return server;
}
