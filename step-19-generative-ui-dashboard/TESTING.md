# Testing: what this server needs tested, and which layer catches what

Step 17 (prompt 2). The server is Stockroom's sales assistant: one Worker that
serves `/mcp`, with D1 (sign-in), Neon behind Hyperdrive (sales data, two
tiers), KV (settings cache), two Durable Objects, two queues with dead-letter
queues, one Workflow, Workers AI, and a cron relay.

## Three layers

| Layer | Where | What it runs against | What only it catches |
| --- | --- | --- | --- |
| **Unit tests** | `test/*.test.ts` (Vitest in the Workers runtime) | One function, with real bindings where it needs them | Logic errors in a single piece: a cursor that unseals for the wrong company, a CSV row that should be refused, a webhook signature, a log line that keeps an email |
| **Integration tests over MCP** | `test/*.test.ts`, `test/tenancy/` | The whole Worker, through OAuth and `/mcp`, as real signed-up users, on the Neon dev branches (`step-19-dev`, both projects) | Wiring and the boundaries between pieces: the token, the scope, the tenant router, row-level security, the confirmation round trip, a queue message that crosses a company. Above all: **one user can never see another company's data** |
| **Evals** | `evals/` (`npm run evals`) and a manual pass in each client | A real model choosing among the real `tools/list` of the deployed server | Whether the *model* picks the right tool, with the right arguments, from a sales manager's own words; tools that overlap or confuse it; descriptions that mislead. No unit or integration test can catch these, because they test the code, not the model's reading of it |

Unit and integration tests run in CI against dedicated Neon test branches, not
the shared dev or production branches. Before the database job can pass,
provision a `step-19-ci` branch in each Neon project and configure repository
secrets `STEP19_CI_DATABASE_OWNER_URL` and
`STEP19_CI_DATABASE_OWNER_URL_ENTERPRISE` with those branch owner URLs. The
workflow fails closed when either secret is missing and never deploys a Worker.
Evals need a deployed server and can incur API charges, so run those only when
explicitly approved.

## Inventory and coverage

Every item below has tests already (carried from earlier steps) unless marked
**new in 17** or **new in 19**.

| Part | Unit | Integration over MCP | Isolation (two companies) | Eval |
| --- | --- | --- | --- | --- |
| 34 tools | `sales`, `orders`, `company`, `documents`, `search`, `reports`, `imports`, `drafts`, `dashboard` | `server.test.ts` (design: names, schemas, annotations, scopes), each tool's own file | `tenancy/cross-tenant.test.ts`: every tool with every option, both directions; fails if a tool is added and not tried there | 30 tool-choice prompts in `evals/prompts.json`; 20 dashboard prompts in `evals/dashboard-prompts.json` |
| Resource `stockroom://schema` | `sales.test.ts` | `cross-tenant` "resources" | yes | n/a (resources are read by the client, not chosen) |
| Prompt `sales_review` | `server.test.ts` | `cross-tenant` "prompts" | yes | n/a |
| Skills (2 shared, 1 per company playbook) | `skills.test.ts` | skills/list, skills/get, resources/read | `cross-tenant` "skills", `cacheScope: private` | manual pass |
| Widgets (order form, orders table, sales chart, task status, KPI cards, data table) | `widgets.test.ts` (tool-to-widget links, payload size and helpers) | `_meta.ui` on results | `open_order_form` lists only my customers; workspace status is scoped to the signed-in user | expected tool and widget in `evals/dashboard-manual-pass.md`, checked in claude.ai and ChatGPT |
| Durable Object `UserState` (drafts, write rate limit) | `drafts.test.ts` | add/view/clear/submit draft | `cross-tenant` "Durable Objects" | eval prompts 14 to 16 |
| Durable Object `EventHub` (webhooks) | `webhooks.test.ts` | subscribe, deliver, signatures | one hub per company | manual |
| Queue `order-imports` + DLQ | `imports.test.ts` (CSV checks, idempotent writes) | `bulk_import_orders` to status | `cross-tenant` step 12 import | eval prompt 22 (choice only) |
| Queue `events` + DLQ, cron relay | `events-flow.test.ts` | outbox to queue to hub | per-company outbox | n/a |
| Workflow `sales-report` | `reports.test.ts` | start, status, approve | other company's report id refused | eval prompts 23, 24 |
| Tasks (`generate_sales_report` as an MCP Task) | `tasks.test.ts` | task create, get, result, cancel | `confirm_sales_report` refused across companies | eval prompt 25 |
| Events (`list_recent_events`, `events/list`) | `events.test.ts` | poll with cursor | cursor from the other company | eval prompt 21 |
| Auth (OAuth, CIMD, DCR, scopes, roles) | `auth.test.ts`, `security.test.ts`, `hardening.test.ts` | the 401 challenge, token for `/mcp` only, `insufficient_scope` | `tenancy/roles-and-tokens.test.ts`: removal and demotion take effect on the next call | manual (sign-in in each client) |
| Confirmations (sealed `requestState`) | `confirm.test.ts` | elicitation and two-call fallback for all 4 destructive tools | a token from company A refused in company B | eval prompts 28 to 30 (choice only) |
| Background authority | `imports`, `reports`, `tasks`, `events-flow` | a user removed or demoted mid-run: the job stops with a reason | yes | n/a |
| Logging and tracing (**new in 17**) | `observability.test.ts`: one `tool_call` line per call with tool, user, duration, outcome and error type; never arguments, results or emails; spans around database, queue and Workflow calls | through a real MCP call | log lines carry only the caller's own company | the trace screenshot |
| Architecture rules (**new in 17**) | `scripts/check-architecture.sh` (CI setup pending) | n/a | rule: no tool input has `orgId` or `userId` | n/a |
| Dashboard shaping rules (**new in 19**) | `dashboard.test.ts`: period comparisons, projections and data-table columns | `widgets.test.ts` and `server.test.ts` | dashboard tools use the verified tenant and the workspace card is per user | 20 prompts; widget rendering is manual |
| Retrieval quality | `npm run eval:retrieval -- --test --check` in CI (step 8) | n/a | per-company passages | n/a |

## What is not tested automatically, and why

- **Widgets drawn by a real host.** The tests check the payload and the link from tool to widget, not how Claude or ChatGPT draws it. That is the manual pass.
- **The deployed Worker's own bindings** (the real Hyperdrive configs, the real queues). Tests use the dev branches and Miniflare's local queues; the live checks after deploy cover the rest.
- **Workers AI (`bge-m3`).** Tests use the deterministic test embedder; `npm run eval:retrieval` on my machine measures the real model.
