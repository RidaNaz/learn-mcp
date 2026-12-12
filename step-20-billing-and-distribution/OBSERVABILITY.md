# Observability: where to look when something breaks

Step 17. The Worker is `learn-mcp-step-20` on this step's own Cloudflare account.
Everything below is in the Cloudflare dashboard under **Workers & Pages →
learn-mcp-step-20 → Observability** (logs and traces) and **Metrics**.

## What the server records

| Signal | Where it comes from | What it holds | What it never holds |
| --- | --- | --- | --- |
| **Structured logs** (Workers Logs) | `logEvent()` in `src/log.ts`: one JSON object per line | `event`, `requestId`, `traceId`, `orgId`, `userId`, `tool`, `outcome`, `errorType`, `ms`, and ids/counts for background work | Tool inputs, results, rows, SQL, tokens, emails. Error messages pass through `errorSummary()` (masks emails, credentials, JWTs, keys; 200 characters) |
| **One `tool_call` line per tool call** | the `registerTool` wrapper in `src/server.ts` | tool, company, user, request, trace, `outcome` (`ok`, `error`, `rate_limited`, `failed`), `errorType` (`forbidden`, `confirmation_refused`, `error`, `rate_limited`, or the thrown error's type such as `pg_42501`), duration in ms | as above |
| **Traces** | `worker.observability.traces` in `cloudflare.config.ts`, plus custom spans from `src/trace.ts` | every request's path: the `POST /mcp` handler, then `mcp.tool <name>`, then `db.transaction`, `queue.send`, `workflow.create` / `send_event` / `status` / `terminate`, `ai.embed`; Cloudflare adds KV, Durable Object and fetch spans itself | the same rule as the logs: span attributes are ids, names, counts and outcomes |
| **Audit log** (step 16) | `audit_log` table in Neon, under row-level security | one row per write call and per refused call | arguments or results |
| **Metrics** | Cloudflare, automatic | requests, errors, CPU time, wall time per invocation; queue backlog and retries; Workflow instances by status | |

The `requestId` is the same in the log lines, the audit row, the queue
message envelope and the Workflow params, so one id follows a job from the
tool call into the background. The `traceId` in a `tool_call` line opens the
trace for that call.

## Where to look, by symptom

| Symptom | First look | Then |
| --- | --- | --- |
| "The tool failed" in Claude or ChatGPT | Logs: filter `event = tool_call` and `outcome != ok`, newest first. `errorType` says which kind | Open its `traceId`: which span failed (`db.transaction`, `queue.send`, …) and how long each took |
| "Sales data is temporarily unavailable" | Logs: `event = db_error`; `code` is the Postgres SQLSTATE (`42501` = row-level security refused, `57P01` = connection killed) | Neon console for the `step-20` branch; `cf hyperdrive get <id>` (host, user `app_rw`, caching off) |
| A slow answer | Traces: sort by duration; the slow span is usually `db.transaction` or `ai.embed` | `npm run db:explain` for a slow search query |
| Clients can't connect or sign in | Logs: `event = mcp_refused` (with `reason`), and the 401s in the request list | `curl -i <url>/.well-known/oauth-protected-resource`; the D1 tables for the user's membership |
| An import never finishes | Logs: `import_message`, `import_dead_letter` for its `importId` | Queues tab: backlog and retries of `learn-mcp-step-20-order-imports` and its DLQ |
| A report is stuck | Logs: `report_started`, `report_engine_stopped`, `sales_report` with its `reportId` | Workflows tab: the instance with that id, its steps and retries |
| Webhooks not arriving | Logs: `event_delivery_failed`, `event_subscription_removed` | the events queue and DLQ; the cron relay's `event_relay` lines |
| A "rate limit" complaint | Logs: `outcome = rate_limited` for that `userId` | the audit log rows with outcome `rate_limited` |
| Someone says they saw another company's data | Audit log and `tool_call` lines for their `userId`: every line carries the `orgId` the token gave | run the cross-tenant suite; it must pass |

## Useful queries (Workers Logs query builder)

- All failed tool calls today: `event = "tool_call" AND outcome != "ok"`, group by `tool`, `errorType`.
- Slowest tools: `event = "tool_call"`, visualise `p95(ms)` grouped by `tool`.
- One company's activity: `orgId = "<id>"` (ids only, never names or emails).
- One request end to end: `requestId = "<id>"`.

## Limits I know about

- Sampling is 100% for logs and traces. Fine at this traffic; lower
  `head_sampling_rate` before real load.
- Local runs (`cf dev`, Vitest) are not traced, so `inSpan` opens no
  span there and just runs the work. On 7 Dec, opening spans in untraced local
  runs made the step 15 event tests fail about one run in three (4/4 passes
  with spans off), so spans are opened only when `isTraced` is true. The spans
  are therefore checked by the deployed trace, not by a test.
- Span status (`setStatus`) does not show in the Cloudflare dashboard, so the
  spans carry `outcome` and `error.type` as attributes instead.
- Traces are not exported anywhere else (no OpenTelemetry destination set). A
  client that wants them in Grafana or Honeycomb adds a destination in the
  dashboard and lists it under `observability.traces.destinations`.
