# Step 14 notes: Long-running work with MCP Tasks

**Live MCP URL:** https://learn-mcp-step-14.rida-naz.workers.dev/mcp

> Step 14 is on a **second Cloudflare account**, so its address is `rida-naz.workers.dev` (with a hyphen), not `ridanaz.workers.dev` like steps 01 to 13. See Problems hit.

## Deploy details

- **Deployed:** 6 Dec 2026 (UTC). The live version is `d487863b-202c-457a-9138-f756b04f3cad`: the code after the new secret and with `BETTER_AUTH_URL` set to the new account's address (the first deploy only revealed that address).
- **Hyperdrive:** two new configs on this account, both connecting as `app_rw` with caching disabled: `learn-mcp-step-14` (`2bf8fef0…`, the shared project's live `step-11` branch) and `learn-mcp-step-14-enterprise` (`47d23bf9…`, the enterprise project's live `step-10` branch). Creating them gave `app_rw` a new random password on both branches, never shown. In the same run, the first account's two configs used by steps 10 to 13 (`842690d0…` and `dbbd8d59…`) were updated with the same password. Hyperdrive tests the database connection when a config is updated, and both updates succeeded, so steps 10 to 13 keep working.
- **Live migration:** `0017_report_tasks.sql` was applied to the shared project's live `step-11` branch and the enterprise project's live `step-10` branch. It used a temporary `.env.production`, deleted straight after. First I checked that the Hyperdrive configs point at those branch hosts.
- **Workflow:** the deploy output lists `workflow: learn-mcp-step-14-sales-report`, and `wrangler workflows list` shows it with script `learn-mcp-step-14` and class `SalesReportWorkflow`.
- **Queues:** the deploy output says `Producer for learn-mcp-step-14-order-imports`, `Consumer for learn-mcp-step-14-order-imports` and `Consumer for learn-mcp-step-14-order-imports-dlq`.
- **New secret:** a fresh `BETTER_AUTH_SECRET` (32 random bytes, never shown).
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`): Workflow `SALES_REPORT`; Queue `ORDER_IMPORTS`; Durable Object `USER_STATE`; D1 `learn-mcp-step-14-auth`; KV `SETTINGS_CACHE`; Hyperdrive `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`; `AI`. The upload was 5,104 KiB (985 KiB gzipped).
- **Live checks:**
  - `POST /mcp` without a token returns 401, with `WWW-Authenticate` pointing at the protected-resource metadata;
  - `/.well-known/oauth-protected-resource/mcp` returns 200;
  - `/.well-known/oauth-authorization-server` returns 200, with `client_id_metadata_document_supported: true`;
  - `/sign-in` returns 200.

## Client support for Tasks (checked 6 Dec 2026)

- **The [extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)** does not list Tasks support for any client yet.
- **Claude:** the step README says Anthropic made Tasks generally available on 24 Nov 2026 for Pro, Max and Ultra plans. My account is on the **Free plan**, and my Claude chats used the fallback tools (see Client testing).
- **ChatGPT:** no Tasks support. It uses the fallback tools.
- So the **real Tasks protocol is proven by the tests** (`test/tasks.test.ts`, raw JSON-RPC with the extension declared), and **both clients are shown on the fallback**, which is what the server should do for a client without Tasks.

## Setup (copied from step 13 on 6 Dec 2026)

- **Copy:** the code was copied from `step-13-cloudflare-workflows/` with its `package-lock.json`, and installed with `npm ci`.
- **Renamed to step 14:** the Worker `learn-mcp-step-14`, `package.json`, the server version `14.0.0`, `BETTER_AUTH_URL`, the D1 scripts, the test client `step-14-test`, the queues `learn-mcp-step-14-order-imports` and `-dlq`, the Workflow `learn-mcp-step-14-sales-report` (so step 14 never takes over step 13's runs), and the CI workflow `step-14-retrieval.yml`.
- **`compatibility_date` is `2026-12-04`**, as in steps 11 to 13: the Workers runtime pinned by the lockfile (workerd 1.20261127.1) accepts dates only up to 2026-12-04. `wrangler.jsonc` explains why, and there is no `nodejs_compat` flag.
- **Its own resources, on the second account** (`account_id` is set in `wrangler.jsonc`):
  - D1 `learn-mcp-step-14-auth`, with both auth migrations. The 3 users, 3 companies, 4 memberships and tenant tiers were copied from step 13's D1.
  - KV `learn-mcp-step-14-settings`, the two queues, the Workflow, and the two Hyperdrive configs.
  - Neon dev branches `step-14-dev` for the tests. The enterprise one is new (from `step-13-dev`). The shared project was full (10 of 10), so its `step-13-dev` was renamed to `step-14-dev`, as in steps 10 to 13.
- **Not separate: the live databases.** Step 14's Hyperdrive configs point at the same live branches as steps 11 to 13 (see Problems hit).

## What changed in step 14 (facts)

- **`src/tasks.ts`, the Tasks extension** (`io.modelcontextprotocol/tasks`, the 2026-07-28 draft):
  - The server advertises the extension in its capabilities.
  - A `tools/call` of `generate_sales_report` from a client that declares the extension (in the request's `_meta` client capabilities) returns a **task** straight away (`resultType: "task"`, with `taskId`, `status`, `statusMessage`, `ttlMs`, `pollIntervalMs`). The task ID **is** the report ID, which is also the Workflow instance ID, so nothing is kept in memory.
  - `tasks/get` reads the report row (the caller's company only, row-level security) and the engine's status, and maps them to a task status: `working` while building (with "Reading 2026-03 (3 of 6 months)" as the status message), `input_required` while waiting for the size confirmation, `completed` with the report as its result once built, `failed` if the job broke, and `cancelled`.
  - `tasks/update` carries the starter's answer to the confirmation form to the Workflow's `waitForEvent`.
  - `tasks/cancel` marks the report cancelled and terminates the Workflow run.
  - **Ownership:** every method finds the task in the caller's company and checks the caller may see it (the starter, or a company admin). Only the starter may answer it. Another company's task ID, or one this user may not see, gets exactly the same "Task not found" error as an ID that doesn't exist. The spec has no `tasks/list`, so nobody can list others' tasks.
  - A client that calls `tasks/*` without declaring the extension gets the spec's error -32021, "Missing required client capability".
- **Migration `0017_report_tasks.sql`** (additive): `from_month`, `to_month` and `order_count` columns on `sales_reports` (a period of at most 24 months), and two new statuses, `awaiting_confirmation` and `cancelled`.
- **The Workflow** (`src/report-workflow.ts`) now takes any run of months. For more than 12 months it first counts the orders, asks the starter to confirm the size, and waits for the answer (`step.waitForEvent`, up to 1 day, then the report expires). When the answer comes, it checks it is from the starter and that the starter is **still a member** of the company (in D1); otherwise, or on a no, the report ends `cancelled` with the reason.
- **New tools:**
  - `generate_sales_report {from, to}` (YYYY-MM): returns a task to a client with Tasks, otherwise a report ID for `get_report_status` (the step 13 fallback). It refuses a period that runs backwards, starts before 2000, ends in the future or covers more than 24 months.
  - `confirm_sales_report {report_id, confirm}`: the fallback's way to answer the size question, starter only.
- **The `TaskStatus` widget** (`ui://stockroom/task-status.html`): a progress bar, the status message, Run it / Cancel buttons while waiting for the confirmation, and the summary table when built.
- `start_sales_report`, `get_report_status` and `approve_report` from step 13 stay unchanged.

## What I built

A Stockroom server that runs a sales report for any period of up to 24 months as an MCP task, on top of the step 13 Workflow. A member asks with `generate_sales_report {from, to}`. If the client declares the Tasks extension, the call returns a task straight away, and the client follows it with `tasks/get`: `working` with the month it is reading, `input_required` when the period is longer than 12 months and the server wants the starter to confirm the size, then `completed` with the report as its result, or `failed` or `cancelled`. The answer to the confirmation goes back with `tasks/update`, and `tasks/cancel` stops the Workflow run. A client without Tasks gets a report ID instead and does the same job with `get_report_status` and `confirm_sales_report`. The TaskStatus widget shows the progress, the Run it / Cancel buttons while it waits, and the summary once it is built.

## Choices and why

- **The task ID is the report ID, which is the Workflow instance ID.** One ID ties the three together, so the server keeps nothing in memory between requests. `tasks/get` reads the report row in Neon and the engine's status, and works out the task status from them.
- **Tasks on top of the Workflow, not a second engine.** The Workflow already gives durable steps, retries and a wait for a person. Tasks only add a standard way for any client to start, follow, answer and cancel that job, so I mapped the Workflow's states to task states instead of building new ones.
- **Ask before a big report, with `input_required`.** More than 12 months means many more database reads, so the Workflow counts the orders first and waits for the starter's yes (`step.waitForEvent`, up to 1 day). The size question is a person's decision, not the model's.
- **Check the starter again when the answer comes.** The yes can arrive hours later. The Workflow checks that the answer is from the starter and that the starter is still a member of the company, in D1, before reading any orders. A removed starter's report ends `cancelled` with the reason.
- **"Task not found" for everything that isn't yours.** Another company's task ID, a task this user may not see and an ID that doesn't exist all get exactly the same error, so a guessed ID tells nobody anything. The spec has no `tasks/list`, so nobody can list others' tasks either.
- **A fallback for clients without Tasks.** Neither of my clients declared the extension, so the same tool returns a report ID, and `confirm_sales_report` answers the size question. The server never depends on a feature the client may not have.
- **A hard limit on the period.** At most 24 months, not before 2000, not in the future, and not backwards. It keeps each Workflow run inside the free plan's 50 subrequests and stops a typo from becoming a huge job.
- **Registered by hand, with Zod.** The SDK has no Tasks runtime yet, so `tasks/get`, `tasks/update` and `tasks/cancel` each have their own Zod schema, the same rule as every tool input.

## Problems hit

- **A second Cloudflare account.** The first account had all 10 free D1 databases in use by steps 04 to 13, which stay live for grading. With my OK, step 14 lives on a second free account under the same login. `wrangler.jsonc` names it with `account_id`, so a login that reaches both accounts always deploys step 14 to the right one. My login had to be granted both accounts on Wrangler's consent page.
- **One database password, four Hyperdrive configs.** Step 14's new configs point at the same live branches as steps 10 to 13, and a config needs the `app_rw` password. Creating them set a new password, so the first account's two configs had to be updated with it in the same run, or steps 10 to 13 would have lost their database. Any future password change must update all four.
- **The SDK hides `inputResponses`.** In MCP SDK 2.4.0 `inputResponses` is a reserved field: the SDK lifts it off the `tasks/update` params before the handler runs. My first handler rejected every answer as "expected record, received undefined". It now reads `ctx.mcpReq.inputResponses` too, and a test answers a task with yes and with no.
- **The SDK has no Tasks runtime yet**, so `tasks/get`, `tasks/update` and `tasks/cancel` are registered by hand with their own Zod schemas (`src/tasks.ts`).
- **Known gap: not measured on a 24-month report.** A Workflow invocation may make 50 subrequests on the free plan. A 24-month report reads one month per step (about 24 database calls plus a few), which should fit, but I haven't measured it live.
- **Test lists not updated at first.** The first full run had 3 failures: two older tests listed every write tool and every resource, and didn't include the two new tools and the new widget. I added them.

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security, `app_rw` without `BYPASSRLS` | Yes | migrations 0009 to 0017; `test/checks.test.ts`, `test/isolation.test.ts` |
| Query check (`org_id = $1` in every statement) | Yes, over the new report SQL | `test/checks.test.ts` |
| Sealed cursors, key derived from `BETTER_AUTH_SECRET` | Yes | `src/cursor.ts` |
| Cross-tenant suite | Yes, and it grew | `test/tenancy/cross-tenant.test.ts` (the two new tools join the every-tool sweep); `test/tasks.test.ts` (another company's task ID and a malformed one get "not found") |
| Retrieval question set in CI | Yes | `.github/workflows/step-14-retrieval.yml` |
| Server-side confirmation for every `destructiveHint: true` tool | Yes; the new tools aren't destructive | `src/confirm.ts`; `test/server.test.ts` |
| Durable Objects: drafts, rate limit, alarm (step 11) | Yes; both new tools are rate limited | `src/user-state.ts`, `test/drafts.test.ts` |
| Queues: imports, idempotent consumer, DLQ (step 12) | Yes, on step 14's own queues | `src/import-queue.ts`, `test/imports.test.ts` |
| Workflows: year report, approval, re-checks (step 13) | Yes | `src/report-workflow.ts`, `test/reports.test.ts` |
| Skills over MCP (step 10) | Yes | `src/skills.ts`, `test/skills.test.ts` |

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-14-dev branches and the
# Workers AI account id and token (see .env.example); .dev.vars from .dev.vars.example
npm run db:migrate          # every tenant database (0017_report_tasks is new in step 14)
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run db:app-url -- --database HYPERDRIVE_ENTERPRISE
npm run auth:migrate:local
npm run build               # widgets into dist/, and the skills bundle
npm run typecheck
npm test                    # both dev databases, the Durable Object, the queues and the Workflow, locally
npm run eval:retrieval -- --test --check   # what CI runs
npm run dev
```

**Fresh-clone check:** a clean copy of only the files git commits passed `npm ci`, `npm run build:widgets` and `npm run typecheck`.

## Tests

**410 tests.** The full suite, run on its own (`npm test`, 408 s) on 6 Dec 2026 against the shared and dedicated `step-14-dev` branches, passed **407 of 410**. The 3 failures were two older tests whose lists of every write tool and every resource didn't yet include the two new tools and the new widget (see Problems hit). After adding them, those two files (`drafts.test.ts` and `tenancy/cross-tenant.test.ts`) passed **50 of 50** on their own. Step 13 had 397. A second full run that evening lost its Neon connection partway ("Connection terminated unexpectedly", "Neon timeout"), so I don't count it.

New or changed in this step:

| File | What it proves |
| --- | --- |
| `tasks.test.ts` (12) | **Periods:** months between two dates, the 24-month limit. **Protocol:** the extension is advertised; `tasks/get` without the extension declared gets -32021. **A task that finishes:** a 12-month report returns a task, goes `working` then `completed`, and its totals match SQL written separately in the test. **`input_required`:** an 18-month report asks for confirmation; answering yes with `tasks/update` completes it, answering no cancels it. **Cancel:** `tasks/cancel` terminates the Workflow run and the task reads `cancelled`. **Authority at run time:** the starter removed from the company while the task waits for confirmation gives `cancelled` with the reason. **Tenant isolation:** another company's task ID and a malformed ID get the same "Task not found". **Visibility:** a member sees only their own tasks, an admin every task in the company. **Fallback:** without the extension, `get_report_status` and `confirm_sales_report` do the same job. **Validation:** backwards, too old, future and too-long periods are refused. |
| `tenancy/cross-tenant.test.ts` | Both new tools join the every-tool sweep in both directions; the new widget is in the resource list. |
| `drafts.test.ts`, `server.test.ts`, `widgets.test.ts`, `database.test.ts` | Both new tools are rate limited like every write tool; the tool list and annotations; the widget link and progress text; migration 0017. |

## Client testing

On the live server (6 Dec 2026), as Rida (admin, shared company).

| Screenshot | Client | Prompt | What it shows |
| --- | --- | --- | --- |
| `claude.png` | Claude | "Generate a sales report for my company from 2026-01 to 2026-06 and give me the totals when it finishes." | `generate_sales_report` and the TaskStatus widget: built, awaiting approval, 118 orders, PKR 3,320,965, by month |
| `claude-2.png` | Claude | (same chat) | Claude's totals: 118 orders, PKR 3,320,965, 16 products to 12 customers, by month, top products |
| `claude-3.png` | Claude | "Now generate a sales report from 2025-01 to 2026-06." | The task **running and waiting**: "awaiting confirmation", "This report covers more than 12 months (133 orders). Run it?" with Run it / Cancel; I answered yes |
| `claude-4.png` | Claude | (same chat) | The 18-month report built: 133 orders, PKR 3,587,165 (no orders before December 2025, so the earlier months show 0) |
| `chatgpt.png` | ChatGPT | "Generate a sales report for my company from 2026-01 to 2026-06. Keep checking until it finishes, then give me the totals." | The same widget in ChatGPT: built, 118 orders, PKR 3,320,965, top products and customers |
| `chatgpt-2.png` | ChatGPT | (same chat) | ChatGPT's totals after re-checking the status: the same 118 orders and PKR 3,320,965 |

**Checked against the live database** (shared project, live `step-11` branch): a separate SQL count of Rida's company's orders gives 118 orders and PKR 3,320,965.00 for January to June 2026 (18, 24, 28, 21, 15 and 12 orders by month, matching the screenshots), and 133 orders and PKR 3,587,165.00 for January 2025 to June 2026 (the first order is on 2025-12-03). The reports are saved as `awaiting_approval`; the 18-month one has `order_count` 133.

### What I learned from the clients

- **The fallback is what both clients actually used.** Claude on the Free plan didn't declare the Tasks extension, so it got a report ID, not a task. The real Tasks protocol is proven by `test/tasks.test.ts`, and the clients prove the fallback works.
- **Claude asked me before running the big report.** For 18 months the widget said "ask the user, then call confirm_sales_report". Claude showed me the question, and only after my "yes" did it call `confirm_sales_report`. The size decision stayed mine.
- **ChatGPT kept checking by itself.** With "keep checking until it finishes", it called the status again until the report was built.
- **Same period, same answer.** Both clients gave 118 orders and PKR 3,320,965 for January to June 2026, and a separate SQL count on the live branch matches.

## Reflection

- **What I learned:** A task is a standard view of a Workflow job that any client can start, follow, answer and cancel.
- **What was hard and how I got past it:** The SDK hid `inputResponses` from my `tasks/update` handler, so I read it from `ctx.mcpReq` instead.
- **What I will learn next on my own:** How a client with real Tasks support follows a task without the fallback.
