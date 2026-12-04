# Step 01: Hello World — My Notes

**Live `/mcp` URL:** https://learn-mcp-step-01.ridanaz.workers.dev/mcp

Deployed 1 December 2026 (version `c6b79d44`, after adding the `title` and `destructiveHint` annotations; first deploy was `c3435ff4`). First deploy also registered my `ridanaz.workers.dev` subdomain.

## What I built

A stateless remote MCP server on Cloudflare Workers, served over Streamable HTTP at `/mcp`.

- `src/index.ts`: one `createMcpHandler` made at module level (never `McpAgent`). `/` returns a plain-text banner, anything else is a 404.
- `src/server.ts`: `buildServer()` makes a fresh `McpServer` for every request, so no request can see another's data.
- Two read-only tools, each with a Zod input schema, an output schema, structured content plus a short text summary, and the annotations `title`, `readOnlyHint: true` and `destructiveHint: false` (the Anthropic Directory requires all three):
  - `greet` (name: 1 to 100 characters, trimmed)
  - `get_time` (optional IANA time zone, defaults to UTC; a bad zone returns a recoverable `isError` message the model can retry from)

## How to run

```bash
cd step-01-hello-world
npm install
npm run dev          # local Worker at http://localhost:8787/mcp
npx @modelcontextprotocol/inspector   # connect to http://localhost:8787/mcp (Streamable HTTP)
npm test             # tests in the Workers runtime
npm run typecheck    # wrangler types && tsc
npm run deploy       # wrangler deploy → learn-mcp-step-01
```

No secrets are needed for this step.

## Tests

`npm test` runs inside the real Workers runtime (`@cloudflare/vitest-plugin`) with a real MCP client: **6 passed, 0 failed** (1 December 2026). `npm run typecheck` passes.

They cover: tool list and annotations, a greeting, an empty name rejected, time zone happy path / default UTC / bad zone, **20 concurrent `greet` calls each getting their own name** (proves no shared state), and a 404 off `/mcp`.

## What went wrong and how I fixed it

- **npm 11 on Node 26 left `package-lock.json` out of sync** with `package.json`, so `npm ci` refused to install. Running `npm install` once regenerated the lockfile; `npm ci` works from it now.
- **The test pool was renamed** in the current `@cloudflare/vitest-plugin` (it is now the `cloudflareTest` Vite plugin, with vitest 5), so older tutorials' `defineWorkersConfig` setup doesn't apply. `vitest.config.ts` uses the new form.
- The test client must send a `Host` header, because the handler checks it (DNS-rebinding protection).

## Why the McpServer is built per request

If `new McpServer()` were created once at module level, every request handled by that Worker isolate would share one server object. A Worker isolate serves many users' requests at the same time, so anything the server held (a connected transport, per-request data, later a user's identity) could leak from one caller to another, or two requests could collide on the same transport. Building it inside the factory gives each request its own server; the 20-concurrent-calls test is the proof.

## Client testing

- [x] claude.ai: the model searched its tools, picked "Stockroom greet" and called `greet` (shown as "Greet someone", the tool's title) → `claude.png`
- [x] ChatGPT (custom MCP server) → `chatgpt.png`

**What happened in Claude:** with the connector named in the prompt, Claude searched the available tools, found my `greet` tool and returned my server's exact text, "Hello, Rida! Welcome to Stockroom." The tool showed under its `title` ("Greet someone"), so the title is what users see.

**What happened in ChatGPT:** with a natural prompt ("Say hello to Ayesha, and what time is it in Karachi right now?") ChatGPT did **not** use my server: it wrote its own greeting and showed its built-in clock widget. Once I named the connector ("Use the Stockroom Step 01 tools to greet Rida…") it called `greet` and returned my server's exact text, "Hello, Rida! Welcome to Stockroom." Lesson for Step 02: ChatGPT prefers its own built-ins for generic asks like the time, so tool descriptions have to make clear when *my* tool is the right one.

## Reflection

- **What I learned:** The McpServer has to be built per request on Workers, because one isolate serves many users at once, and anything kept at module level could leak between them.
- **What was hard and how I got past it:** ChatGPT ignored my tool and used its own clock for a normal prompt. Naming the connector fixed it, and it taught me that tool titles and descriptions decide whether a tool gets found at all.
- **What I will learn next on my own:** How Cloudflare's Workers limits (CPU time, memory, isolates) affect an MCP server under real traffic.
