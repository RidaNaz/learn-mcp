import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Builds a brand-new MCP server with its tools registered.
 *
 * It is called once per request by the handler in index.ts, so nothing a
 * request does can leak into the next one: the spec (2026-07-28) has no
 * sessions, and any copy of the Worker may answer any request.
 */
export function buildServer(): McpServer {
  const server = new McpServer({ name: "stockroom-hello", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for one person. Use this when the user asks you to greet, welcome or say hello to someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The person's name, as they would like to be addressed, e.g. 'Ayesha'"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { title: "Greet someone", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      // Structured content for the client, plus a short text summary for the model.
      return { content: [{ type: "text", text: greeting }], structuredContent: { greeting } };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time. Pass an IANA time zone such as 'Asia/Karachi' or 'America/New_York' to get local time there; leave it out for UTC. Use this for any question about what time or date it is now.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA time zone name, e.g. 'Asia/Karachi'. Defaults to 'UTC'."),
      }),
      outputSchema: z.object({ timezone: z.string(), iso: z.string(), local: z.string() }),
      annotations: { title: "Get the current time", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();
      let local: string;
      try {
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A recoverable error: the model can read this and retry with a valid zone.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `'${zone}' is not a valid IANA time zone. Try a name like 'Asia/Karachi', 'Europe/London' or 'UTC'.`,
            },
          ],
        };
      }
      const result = { timezone: zone, iso: now.toISOString(), local };
      return { content: [{ type: "text", text: `It is ${local} (${zone}).` }], structuredContent: result };
    },
  );

  return server;
}
