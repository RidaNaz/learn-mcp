# Step 13 notes: Durable jobs with Cloudflare Workflows

**Live MCP URL:** https://learn-mcp-step-13.ridanaz3.workers.dev/mcp

> **Moved on 16 Dec 2026 so this step has its own Hyperdrive configs and live data.** The AI Examination Board found that steps 10 to 13 shared Hyperdrive configs, and so live data, because the first Cloudflare account had used its 10 free configs. Step 13 now runs on a fourth free account ("Rida Naz 3") with resources no other step uses:
>
> - **Hyperdrive:** `learn-mcp-step-13` (`0809c4dfcabb4a619f0a62a9e2000478`) for Neon project `learn-mcp-4`, branch `step-13`, and `learn-mcp-step-13-enterprise` (`fc50d89a4cc84156827c61554dca6a46`) for `learn-mcp-enterprise-4`, branch `step-13`. Both connect as `app_rw` with a fresh password and have query caching off.
> - **Neon:** both branches have exactly this step's migrations (0001 to 0016) and a copy of the live data the step used before: 440 orders in the shared project, 438 in Minahil's dedicated one, the import history and the 6 sales reports. Every table's row count matched the source.
> - **Also new:** D1 `learn-mcp-step-13-auth` (users, companies and members copied from the old one), KV, queues, the Workflow, and a fresh `BETTER_AUTH_SECRET`. Version `b4511dff-0707-4400-953f-b25e969a900c`.
> - **Checked:** `POST /mcp` without a token gives 401; the protected-resource and authorization-server metadata give 200.
> - **Tested again in Claude and ChatGPT after the fix (16 Dec):** I connected the new URL in both clients, signed in as Rida and asked "my sales summary for this year". Both answered from the new branch with 208 orders and PKR 5,661,855 for 1 Jan to 16 Dec 2026, the same as a direct query on it: `claude-3.png` and `chatgpt-3.png` (rows in Client testing).
> - The old URL, https://learn-mcp-step-13.ridanaz.workers.dev/mcp, still runs on the first account with its old configs. The deploy details below, and screenshots `claude.png`, `claude-2.png`, `chatgpt.png`, `chatgpt-2.png` and the two Cloudflare Workflow screenshots, are from 6 Dec, on that URL.

## Deploy details

- **Deployed:** 6 Dec 2026 (UTC). Code version `94b20082-bf29-485a-b836-b4f0051c99ec`; the live version is `da35d4f7-9015-4cc1-99d6-368158375fdc` (the same code, after the new secret).
- **Live migration:** `0016_sales_reports.sql` was applied to the shared project's live `step-11` branch and the enterprise project's live `step-10` branch. Those are the branches step 13's reused Hyperdrive configs point at (see Problems hit). It used a temporary `.env.production`, deleted straight after. First I checked that both Hyperdrive configs point at those branch hosts, connect as `app_rw` and have caching disabled.
- **Workflow:** the deploy output lists `workflow: learn-mcp-step-13-sales-report`, and `wrangler workflows list` shows it with script `learn-mcp-step-13` and class `SalesReportWorkflow`.
- **Queues:** the deploy output says `Producer for learn-mcp-step-13-order-imports`, `Consumer for learn-mcp-step-13-order-imports` and `Consumer for learn-mcp-step-13-order-imports-dlq`.
- **New secret:** a fresh `BETTER_AUTH_SECRET` (32 random bytes, never shown), so tokens from step 12 don't work here.
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`):
  - Workflow `SALES_REPORT` (`SalesReportWorkflow`);
  - Queue `ORDER_IMPORTS`;
  - Durable Object `USER_STATE` (`UserState`);
  - D1 `learn-mcp-step-13-auth`;
  - KV `SETTINGS_CACHE`;
  - Hyperdrive `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`, both reused (see Problems hit);
  - `AI`.

  The upload was 5,076 KiB (979 KiB gzipped).
- **Live checks:**
  - `POST /mcp` without a token returns 401, with `WWW-Authenticate` pointing at the protected-resource metadata;
  - `/.well-known/oauth-protected-resource/mcp` returns 200;
  - `/.well-known/oauth-authorization-server/api/auth` returns 200, with `client_id_metadata_document_supported: true`;
  - `/sign-in` returns 200.

## Setup (copied from step 12 on 6 Dec 2026)

- **Copy:** the code was copied from `step-12-queues/` with its `package-lock.json`, and installed with `npm ci`.
- **Renamed to step 13:**
  - the Worker `learn-mcp-step-13`, `package.json`, and the server and widget version `13.0.0`;
  - `BETTER_AUTH_URL`, the D1 scripts, the test client `step-13-test` and the script comments;
  - the queues `learn-mcp-step-13-order-imports` and `-dlq`, so step 13 never takes step 12's import messages;
  - the CI workflow `step-13-retrieval.yml`.
- **`compatibility_date` is `2026-12-04`.** The step was created on 2026-12-06 (UTC), but the Workers runtime pinned by the lockfile (workerd 1.20261127.1) accepts dates only up to 2026-12-04, as in steps 11 and 12. `wrangler.jsonc` explains why, and there is no `nodejs_compat` flag.
- **Its own resources:**
  - D1 `learn-mcp-step-13-auth`, with both auth migrations. The 3 users, 3 companies, 4 memberships and tenant tiers were copied from step 12's D1. This is the free plan's 10th D1 database.
  - KV `learn-mcp-step-13-settings` (bound as `SETTINGS_CACHE`).
  - Queues `learn-mcp-step-13-order-imports` and `learn-mcp-step-13-order-imports-dlq`.
  - The Workflow `learn-mcp-step-13-sales-report` (bound as `SALES_REPORT`). The step number is in the name, so step 14, which copies this config, can't take over this step's runs.
  - Neon dev branches `step-13-dev` for the tests. In the enterprise project it is a new branch made from `step-12-dev` (9 of 10 branches). The shared project was full (10 of 10), so, with my OK, its `step-12-dev` was **renamed** to `step-13-dev`, as was done for steps 10 and 11. Step 12 is already tagged; its local `.env` now points at step 13's dev data, which only gained a table.

## What changed in step 13 (facts)

- **Migration `0016_sales_reports.sql`:** one table, `sales_reports`, with `org_id` under forced row-level security. A row holds the report ID (the same as the Workflow run's instance ID), who started it, the year, an `as_of` date fixed at the start, the status (`running`, `awaiting_approval`, `published`, `refused`, `expired`, `failed`), the step it is on, the reason it stopped, the summary as JSON, who approved it and when it was published. Checks make a published report always have an approver and a publish time, and a ready or published report always have a summary. The connector may read and add reports, and update only the progress columns. It can't delete a report, and nobody may `TRUNCATE`.
- **The Workflow** (`src/report-workflow.ts`; the class `SalesReportWorkflow` is in `src/index.ts`, the one file that uses the tenant router):

  | Step | What it saves | Why a retry is safe |
  | --- | --- | --- |
  | `check the starter` | `null`, or the refusal reason | Reads D1 only |
  | `read 2026-01` … `read 2026-11` (one per month) | that month's totals per product and per customer, in cents (never raw rows) | A read, limited to orders on or before the fixed `as_of`; the step also sets `current_step`, which writes the same value twice |
  | `add up the year` | the summary: totals by month, top 10 products, top 10 customers | A pure function; ties are broken by name |
  | `save the report` | — | `UPDATE … WHERE status = 'running'`: a second run finds it saved and changes nothing |
  | `wait for approval` | the approval event | `step.waitForEvent`, up to 7 days; the run hibernates and uses no CPU |
  | `publish` | published or refused | Re-checks the approver and starter in D1 first; `UPDATE … WHERE status = 'awaiting_approval'` publishes only once |

  Every database step retries 3 more times (5, 10 and 20 seconds apart, at most a minute per try). If a step still fails, `record the failure` ends the report as `failed` with the step's name and what to do next. If nobody approves within 7 days, `record the expiry` ends it as `expired`.
- **Three new tools:**
  - `start_sales_report {year}`: any member. It records the report, starts the run with the tenant envelope as its params, and returns the report ID straight away. It refuses a year that hasn't started, and more than 3 of one user's reports building at once. It counts toward the per-user write rate limit (step 11).
  - `get_report_status {report_id?}`: read-only. It returns the state, the current step, any reason, the next step to take and, once built, the summary. It finds the report in the caller's company first; a member sees their own reports and an admin sees every report in the company. If the engine says a run died without recording why, it shows `failed`.
  - `approve_report {report_id}`: company admins only, for a report waiting for approval in their own company. It sends the approval event.
- **`step.sleep` is not used.** The only wait in this job is for a person, which `step.waitForEvent` does: it resumes as soon as the approval comes, where a sleep would wait the full time.

### Limits and pricing that matter (Workers Free plan, checked on 6 Dec 2026)

From Cloudflare's [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/) and [pricing](https://developers.cloudflare.com/workflows/reference/pricing/) pages:

| Limit (free plan) | Value | What it means for this report |
| --- | --- | --- |
| Workflows on the free plan | Included | No extra cost to run this step |
| Steps per Workflow | 1,024 | A report uses at most 17 (12 months + 5) |
| Steps per day | 3,000 | About 175 full reports a day |
| A step's saved result | 1 MiB | Why a month step saves totals, never raw order rows |
| CPU per step | 10 ms | The steps mostly wait on the database, and waiting isn't CPU time |
| Subrequests per invocation | 50 | Why the company's database is looked up once (see Problems hit) |
| Concurrent instances per account | 100 | Reports **waiting for approval don't count** toward it |
| Completed instance state kept | 3 days | The report itself lives in Neon, so nothing is lost when the engine forgets a run |

## What I built

A Stockroom server that builds a year-end sales report as a durable background job, and holds it until a manager approves it. Any member asks for a year with `start_sales_report`. The server records the report in Neon, starts a Cloudflare Workflow run whose ID is the report ID, and answers straight away. The Workflow reads the year one month per step, adds the months up into totals by month, product and customer, and saves the report. Then it hibernates, waiting for an approval event. `get_report_status` shows the model which step the report is on, why it stopped if it did, what to do next and, once it is built, the report itself. A company admin approves it with `approve_report`, which sends the event. Right before publishing, the Workflow checks again that the approver is still an admin and the starter is still a member. A step that fails is retried. If it keeps failing, the report ends as failed, naming the step. If nobody approves within 7 days, it expires.

## Choices and why

- **A Workflow, not one long tool call.** A year of orders plus a wait for a person that can last days doesn't fit in one request. The tool returns a report ID in a second, and the job lives on in the Workflow, surviving crashes and redeploys.
- **A Workflow, not a queue.** This is one job with ordered steps, a wait in the middle and one status to follow. That's a Workflow's job. The order imports (step 12) were many independent pieces of work, which is a queue's.
- **One step per month.** Each step reads a month and saves only that month's small totals, never raw orders. A step's saved result can be at most 1 MiB, a retry redoes one month instead of the whole year, and `get_report_status` can say which month it is on.
- **Every step is safe to run twice.** The reads stop at an `as_of` date fixed when the report starts, so a retried month reads exactly what the first try read. Adding up the year is a pure function. Saving and publishing are updates that only move the status forward from the state they expect. A test makes one month fail twice and gets the same report as a clean run.
- **`step.waitForEvent` for the approval, not `step.sleep`.** The report should be published as soon as the manager approves, not after a fixed time. While it waits, the run uses no CPU and doesn't count toward the free plan's 100 running instances. I didn't add a sleep that the job doesn't need.
- **The rights are checked again right before publishing.** The approval can come days after the report started, and the approver can be demoted even after approving. So the publish step reads both people's current membership and role in D1 first. If either right is gone, the report is refused with the reason and nothing is published. A test demotes the approver between the approval and the publish step.
- **The report lives in Neon, not only in the Workflow.** The engine forgets a finished run after 3 days on the free plan, but a report is a business record. It sits in a table under row-level security, so the status tool looks the report up in the caller's company first. Another company's report ID finds nothing and is never passed to the engine.
- **Any member may start, only an admin may approve.** Reading the company's own sales is something every member may do. Publishing a company-wide report is an admin's decision, the same rule as the other company-wide tools. A member sees their own reports, and an admin sees every report in the company.
- **Failures say where, why and what next.** A step that never recovers ends the report as `failed`, with the step's name and "start a new report". The raw database error goes only to the logs.

## Problems hit

- **Hyperdrive limit again.** All 10 free Hyperdrive configs are in use, so, with my OK, step 13 **reuses the same configs as step 12**: step 11's shared config and step 10's enterprise config. Rida's company's live data is the shared project's `step-11` branch (steps 11 to 13), and Minahil's is the enterprise project's `step-10` branch (steps 10 to 13). Migration 0016 only adds a table, so the earlier steps keep working. Each company still has its own database and tier, so tenant isolation doesn't change. The tests use their own `step-13-dev` branches. **Fixed on 16 Dec 2026:** the step moved to its own configs and branches (see the note at the top).
- **Close to the free plan's subrequest limit.** A Workflow invocation may make only 50 subrequests on the free plan. The first version looked up the company's database in D1 in every step, so a run made about 28 subrequests before the approval wait. That fit, but with little room to spare. Now the first step saves the company's database in its result, and later steps reuse it, which brings it to about 15. All 397 tests passed before the change, and the full suite was run again after it.
- **The copy renamed a line in the bootcamp's README.** The rename ran over the whole new folder, which already held the bootcamp's own `README.md`, and changed one line in it. It was restored from git straight away, and git shows it unchanged.

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security, `app_rw` without `BYPASSRLS` | Yes, and on the new table | migrations 0009 to 0016; `test/checks.test.ts` (17 tables with `org_id`, all forced; the grants matrix), `test/isolation.test.ts` (the data matrix now covers `sales_reports`) |
| Query check (`org_id = $1` in every statement) | Yes, and it covers the new `REPORT_SQL` | `test/checks.test.ts` |
| Sealed cursors, key derived from `BETTER_AUTH_SECRET` | Yes | `src/cursor.ts` |
| Cross-tenant suite | Yes, and it grew | `test/tenancy/cross-tenant.test.ts`: the three report tools join the every-tool sweep, plus the other company's report ID refused by status and approval, in both directions |
| Retrieval question set in CI | Yes | `.github/workflows/step-13-retrieval.yml` |
| Server-side confirmation for every `destructiveHint: true` tool | Yes (`remove_member`, `add_policy_document` when it replaces, `clear_draft`); the new tools aren't destructive | `src/confirm.ts`; `test/server.test.ts` lists the destructive tools |
| Durable Objects: drafts, the per-user rate limit, the alarm (step 11) | Yes; `start_sales_report` and `approve_report` are rate limited too | `src/user-state.ts`, `test/drafts.test.ts` |
| Queues: background imports, idempotent consumer, dead-letter queue (step 12) | Yes, on step 13's own queues | `src/import-queue.ts`, `test/imports.test.ts` |
| Skills over MCP (step 10) | Yes | `src/skills.ts`, `test/skills.test.ts` |

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-13-dev branches and the
# Workers AI account id and token (see .env.example); .dev.vars from .dev.vars.example
npm run db:migrate          # every tenant database (0016_sales_reports is new in step 13)
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run db:app-url -- --database HYPERDRIVE_ENTERPRISE
npm run auth:migrate:local
npm run build               # widgets into dist/, and the skills packed into dist/skills-bundle.ts
npm run typecheck           # server, tests, scripts and widgets
npm test                    # both dev databases, the Durable Object, the queues and the Workflow, locally
npm run eval:retrieval -- --test --check   # what CI runs
npm run dev                 # wrangler dev also runs the Workflow and the queues locally
```

## Tests

**397 tests, 397 passing**, run on their own (`npm test`, 340 s) on 6 Dec 2026, against the shared and dedicated `step-13-dev` branches, with the Workflow, the queues and the Durable Object running locally. Step 12 had 379. An earlier full run also passed 397. It ran before the change that looks up the company once (see Problems hit), and the run above is after it.

New or changed in this step:

| File | What it proves |
| --- | --- |
| `reports.test.ts` (14) | **Summary:** a past year has 12 months, the year in progress the months so far, a future year none. Money adds up exactly in cents. Products and customers are merged by ID, with ties broken by name. At most 10 of each are listed, and the same months always give the same summary. **Through MCP, on the local Workflows engine:** start, then running, then awaiting approval, then approve, then published. The totals match SQL written separately in the test. Approving again is refused. A future year is refused, and a report still being built can't be approved. A member can start a report and see their own, but not approve, and can't see the admin's. The admin sees every report. A fourth report building at once is refused. **Authority at run time:** the approver is demoted after approving and before the publish step, and the report ends `refused`, with no approver and no publish time. A starter removed before publishing gives `refused` with the reason. With both rights intact, the same approval publishes. **Durability:** a month step failing twice is retried, and the run saves the same summary as a clean run. A step that never recovers ends `failed`, naming the step and what to do next, with no raw error shown. No approval in time ends it `expired`. **Idempotent writes:** saving twice keeps the first report, publishing twice publishes once, and an ended report can't be ended again. |
| `tenancy/cross-tenant.test.ts` | **Tenant isolation:** in both directions (shared ↔ dedicated tier), the three report tools join the every-tool sweep. The other company's report ID gets exactly the same "no report" answer as an ID that exists nowhere, from both `get_report_status` and `approve_report`. Its report is still waiting afterwards, untouched. |
| `isolation.test.ts`, `checks.test.ts` | The new table in the data matrix (no company set: no rows; company A set: only A's), forced row-level security and its policy, the grants (insert, plus only the progress columns updatable), and the query check over `REPORT_SQL`. |
| `drafts.test.ts`, `server.test.ts`, `database.test.ts` | `start_sales_report` and `approve_report` are rate limited like every write tool, the three new tools and their annotations, and migration 0016. |

## Client testing

Both on the live server (6 Dec 2026), as Rida (admin, shared company), one chat per client. Each chat used two prompts:
1. "Start a 2026 sales report, then keep checking its status until it's ready and show me the totals and top products."
2. "Approve that report, then check it again and confirm it's published."

| Screenshot | Client | What it shows |
| --- | --- | --- |
| `claude.png` | Claude | `start_sales_report`, then `get_report_status` until ready: report `69aea51f…` awaiting approval, orders up to 6 Dec 2026, 208 orders, PKR 5,661,855, 16 products to 12 customers, the best and weakest months, and the top products (Cooking oil 5L PKR 961,700 first) |
| `claude-2.png` | Claude | The top customer (Madina Cash & Carry, PKR 1,003,670), and Claude saying it hadn't approved until asked. Then `approve_report` and `get_report_status`: "published", with the same figures |
| `chatgpt.png` | ChatGPT | Its own report (`7c7cafbb…`), built and "Awaiting admin approval", with the same totals and the top 10 products |
| `chatgpt-2.png` | ChatGPT | Approved, then re-checked: state `published`, current step `published`, no reason, next step "Done", published 10:27:27 UTC |
| `claude-3.png` | Claude, 16 Dec, **new URL** (ridanaz3) | After the move to its own Hyperdrive config. Rida asked "my sales summary for this year"; `Stockroom step 13 · get_sales_summary` drew the sales-by-month widget: 2026-01-01 to 2026-12-16, 208 orders, PKR 5,661,855. These match a direct query on the new `learn-mcp-4` `step-13` branch. |
| `chatgpt-3.png` | ChatGPT, 16 Dec, **new URL** (ridanaz3) | The same question as Rida in ChatGPT: the same widget and totals (208 orders, PKR 5,661,855), marked "Live Stockroom data retrieved". |

**In the Cloudflare dashboard** (Workers & Pages, then Workflows, then `learn-mcp-step-13-sales-report`):

| Screenshot | What it shows |
| --- | --- |
| `cloudflare-workflow-instances.png` | The **Instances** tab: 2 complete, 0 errored, 0 waiting. The two runs are `7c7cafbb…` (ChatGPT's, 2 min 8 s) and `69aea51f…` (Claude's, 53 s), the same IDs as in the chats. Each duration includes the time the run waited for approval. |
| `cloudflare-workflow-metrics.png` | The **Metrics** tab: 0 retries, 32 steps, ~133 ms total CPU and 303.1 kB of storage for both runs. 11 runs (invocations, since a run counts again each time it resumes after waiting). Each step's CPU stays far under the free plan's 10 ms per step, because the steps mostly wait on the database. |

**Checked against the live database** (shared project, live `step-11` branch):
- Both reports are `published`, with an approver and a publish time: `69aea51f…` at 10:26:11 UTC and `7c7cafbb…` at 10:27:27 UTC.
- Both summaries hold 208 orders, PKR 5,661,855, Cooking oil 5L as the top product, and Madina Cash & Carry (PKR 1,003,670) as the top customer.
- A separate SQL count of Rida's company's 2026 orders up to 6 Dec gives the same 208 orders and PKR 5,661,855.00.

### What I learned from the clients

- **Neither client waits by itself.** "Keep checking until it's ready" made both call `get_report_status` again until it was. The `next_step` field tells them to wait and check again.
- **Claude didn't approve on its own.** After building the report, it said a company admin has to approve it and asked first. Approval stays a person's decision, even when the model holds the tool.
- **Two reports, one answer.** Two separate runs, started from two clients a minute apart, gave identical summaries, because each step reads only orders up to the fixed `as_of` date.

## Reflection

- **What I learned:** A Workflow turns a long job into saved steps, so a crash or redeploy picks up where it stopped instead of starting again. Each step has to give the same result if it runs twice, and the people's rights have to be checked again right before the step that publishes, because the approval can come days later.
- **What was hard and how I got past it:** Fitting the step into the free plan. Hyperdrive and the Neon branches were already full, so I reused step 12's configs and renamed the dev branch. Each run was also close to the 50-subrequest limit, so I looked the company up once in the first step. Testing a demotion between approval and publishing was tricky too, until I used the test plugin's mocked approval event.
- **What I will learn next on my own:** How the MCP Tasks extension (step 14) can put a standard status on top of this Workflow, and how Workflow rollback handlers could undo a step that partly succeeded.
