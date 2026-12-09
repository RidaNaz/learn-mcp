# Changelog: Stockroom sales MCP server

One entry per production release, newest first. The version is the server's
own (`src/server.ts`, `new McpServer({ version })`); each deploy also gets a
Cloudflare Worker version ID, listed with it. RELEASE.md says how to add one.

## 18.0.0 (9 Dec 2026), Worker version 81530c86 (production), 2fa50d1a (staging)

- **New:** staging and production environments that share no resource
  (wrangler.jsonc `env.staging`), each with its own D1, KV, queues, Workflow,
  rate-limit namespace, Hyperdrive configs, Neon branches and secrets.
- **New:** CI/CD (`.github/workflows/step-18-ci.yml`): tests on every push;
  staging deploy, live checks, the cross-tenant suite against staging and an
  eval gate on `main`; production only after a manual approval.
- **Fixed:** events sorted by their number as text (`ORDER BY seq` on a
  `seq::text` column), so `list_recent_events` could show an older order as
  the newest and `events/poll` could skip an event once the numbers crossed a
  digit boundary. Now sorted as numbers, with a test (steps 15 to 17 keep the
  bug as a known gap in their NOTES).
- **Moved:** a third Cloudflare account, so the URL changed to
  `https://learn-mcp-step-18.ridanaaz.workers.dev/mcp`. Clients reconnect
  (a token is issued for one server URL).
- No tool, argument or result shape changed since step 17 (17.0.0), so saved
  prompts keep working.
