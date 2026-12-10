# Changelog: Stockroom sales MCP server

One entry per production release, newest first. The version is the server's
own (`src/server.ts`, `new McpServer({ version })`); each deploy also gets a
Cloudflare Worker version ID, listed with it. RELEASE.md says how to add one.

## 19.0.0 (10 Dec 2026), Worker version cffd2e7d (production)

- **New:** KPI cards for a sales overview and personal workspace status, a
  sales forecast chart with dashed projected months, and typed data tables for
  fixed business questions.
- **New:** three read-only dashboard tools that let the model select a screen
  from the user's intent, with plain-text results for clients without MCP Apps.
- **New:** focused dashboard evaluation prompts and a manual checklist for
  verifying tool choice and widget rendering in claude.ai and ChatGPT.
