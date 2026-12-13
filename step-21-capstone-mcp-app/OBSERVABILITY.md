# Observability: where to look when something breaks

Step 21. The Worker is `learn-mcp-step-21`. Logs and traces are in the Cloudflare dashboard under **Workers & Pages → learn-mcp-step-21 → Observability**. The Worker is not deployed yet, so this describes what the code records once it is.

## What the server records

| Signal | Where | What it holds | What it never holds |
| --- | --- | --- | --- |
| Structured logs | `logEvent()` in `src/log.ts`, one JSON object per line | `event`, `requestId`, `traceId`, `orgId`, `userId`, `tool`, `outcome`, `errorType`, `ms` | Tool inputs, results, rows, SQL, tokens, emails. Errors go through `errorSummary()` |
| One `tool_call` line per tool call | the `registerTool` wrapper in `src/server.ts` | tool, company, user, request, trace, `outcome` (`ok`, `error`, `rate_limited`, `failed`), `errorType`, duration | the same |
| Traces | `observability.traces` in `cloudflare.config.ts`, spans from `src/trace.ts` | `POST /mcp`, then `mcp.tool <name>`, then `db.transaction` | ids, names, counts and outcomes only |
| Audit log | `audit_log` in Neon, forced row-level security | one row per write, and per refused call: company, user, request, tool, outcome, time | arguments, notes, names, emails |
| Follow-up | Workflow `learn-mcp-step-21-order-follow-up` | the instance id is rebuilt from the company, the order reference and the kind (`approval` or `remainder`) | |

The `requestId` on a tool call is the same id the follow-up carries, so one request can be followed into the wait.

## Where to look

| Symptom | First look | Then |
| --- | --- | --- |
| A tool failed in Claude or ChatGPT | Logs: `event = tool_call` and `outcome != ok` | Open `traceId`. `errorType` is `forbidden`, `confirmation_refused`, `rate_limited`, or a Postgres code such as `42501` |
| Stock is temporarily unavailable | Logs: `event = db_error` | The Neon branch for this step. Hyperdrive caching stays off |
| A follow-up did nothing | Workflows: the instance id. Output `kind: stopped` means the starter was no longer a manager or a member | D1 `member` for that user and company |
| Someone says they saw another company's data | Every `tool_call` line has the `orgId` from the token | Run `npx vitest run test/tenancy`. It must pass |

## Useful log filters

- Failed calls: `event = "tool_call" AND outcome != "ok"`.
- One company: `orgId = "<id>"`. Ids only, never a name or an email.
