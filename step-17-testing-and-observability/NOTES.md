# Step 17 notes: Testing and observability

**Live MCP URL:** https://learn-mcp-step-17.rida-naz.workers.dev/mcp

> Step 17 is on the **second Cloudflare account** (like steps 14 to 16), so its address is `rida-naz.workers.dev`, with a hyphen. Its databases are the `step-17` branches of the Neon projects `learn-mcp-2` and `learn-mcp-enterprise-2`.

## Deploy details

- **Deployed:** 7 Dec 2026 (UTC).
  - First deploy: code version `c59e4d49-0c64-4c70-bad4-4134d33d3f29`, then `43d7b907-258d-4cc4-9de5-96d786c377cc` after the new secrets.
  - Redeploy with the socket-log fix (see Problems hit): `163298b3-3280-46be-aec7-dd44abe63217`.
  - Redeploy with the three tool-description changes from the Claude manual pass (see Evals): `80507db2-b710-4562-b0f4-d1647f60174d`.
  - Redeploy on 8 Dec 2026 with two more description changes from the ChatGPT pass (`list_recent_events`, `list_orders`): **`a1723bd3-3bfc-4be9-8966-c079377388fe`**, the live version.
- **No live migration needed:** step 17 adds no Neon migration. Both live `step-17` branches already had all 19 (`schema_migrations` counted 19 in each), and D1 said "No migrations to apply".
- **Hyperdrive:** `04fe688a…` (`learn-mcp-2`) and `dfad8f8c…` (`learn-mcp-enterprise-2`). Before deploying I checked that both point at the live `step-17` branch hosts, connect as `app_rw`, and have caching disabled.
- **New secrets:** a fresh `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY`, each 32 random bytes piped straight into `wrangler secret put`, never shown.
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`):
  - Durable Objects `USER_STATE` (UserState) and `EVENT_HUB` (EventHub);
  - Workflow `SALES_REPORT` (`learn-mcp-step-17-sales-report`);
  - Queues `ORDER_IMPORTS` and `EVENTS`, with consumers for `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `learn-mcp-step-17-events` and `-events-dlq`;
  - Cron trigger `* * * * *` (the outbox relay);
  - Rate limit `READ_LIMIT` (120 requests per 60 s);
  - D1 `learn-mcp-step-17-auth`, KV `SETTINGS_CACHE`, Hyperdrive `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`, and `AI`.

  **New in step 17:** `observability.traces` is on (100% sampling) beside the logs, so every request is traced.
- **Live checks:**
  - `POST /mcp` without a token returns 401 with `WWW-Authenticate` pointing at the protected-resource metadata;
  - `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` return 200, with `client_id_metadata_document_supported: true`;
  - `/sign-in` returns 200.

## Setup (copied from step 16 on 7 Dec 2026)

- **Copy:** the code was copied from `step-16-security-hardening/` with its `package-lock.json`, and installed with `npm ci`.
- **Renamed to step 17:**
  - the Worker `learn-mcp-step-17`, `package.json`, the server version `17.0.0` and `BETTER_AUTH_URL`;
  - the queues, dead-letter queues and Workflow (`learn-mcp-step-17-…`);
  - the rate-limit namespace (`1701`);
  - the CI workflows `step-17-retrieval.yml` and the new `step-17-ci.yml`.
- **`compatibility_date` is `2026-12-07`**, the day the step was created (UTC). There is no `nodejs_compat` flag.
  - Steps 11 to 16 stayed on `2026-12-04` because their runtime (workerd 1.20261127.1) refuses any later date: Vitest failed to start with "newest date supported … is 2026-12-04".
  - Step 17 moves to wrangler 4.171.0 and `@cloudflare/vitest-plugin` 1.10.3 (workerd 1.20261201.1), which accept today's date.
- **Its own resources, on the second account:**
  - D1 `learn-mcp-step-17-auth`, with the users, companies, memberships and tiers copied from step 16's D1;
  - KV `learn-mcp-step-17-settings`;
  - four queues and the Workflow above;
  - Neon branches `step-17` (live), `step-17-dev` (tests) and `step-17-ci` (CI) in both projects (7 of 10 branches per project);
  - the two Hyperdrive configs, with a new `app_rw` password on each step-17 branch.

## What changed in step 17 (facts)

- **Test plan** ([TESTING.md](TESTING.md)): three layers, what each one catches, and an inventory of every tool, resource, prompt, skill, widget, Durable Object, queue, Workflow, task and event, with the test that covers it and what is not tested automatically.
- **Per-user tests** (`test/tenancy/same-company.test.ts`, new): two people in the **same** company. They see the same orders, but one person's draft, imports and cursor are invisible to the other, and no tool takes a user id.
- **Evals** (`evals/`):
  - **30 prompts** from a sales manager and staff (`evals/prompts.json`), each with the expected tool, arguments and widget.
  - **`npm run evals`** (`scripts/evals.ts`), in two parts:
    - a choice-only run that reads `tools/list` from the server and checks the model's first tool call;
    - a run through the **Claude API's MCP connector** against the deployed server, for the read-only prompts.
  - **`npm run evals:login`** signs in once with OAuth (PKCE, `sales:read` only) and keeps the refresh token in the git-ignored `.env`.
  - The **manual pass** sheet is `evals/manual-pass.md`.
  - `evals/tool-review.md` lists 8 groups of overlapping tools for me to decide on.
- **Observability** ([OBSERVABILITY.md](OBSERVABILITY.md)):
  - Workers traces are on.
  - `src/trace.ts` adds named spans: `mcp.tool <name>`, `db.transaction`, `queue.send`, `workflow.create`, `workflow.send_event`, `workflow.status`, `workflow.terminate` and `ai.embed`.
  - Every tool call writes one `tool_call` log line: request, trace, company, user, tool, outcome, error type and duration. It never holds inputs, rows, SQL, tokens or emails.
  - OBSERVABILITY.md says where to look for each symptom.
- **Architecture as the control** ([ARCHITECTURE.md](ARCHITECTURE.md), `scripts/check-architecture.sh`):
  - **A1:** only `src/db.ts` opens a transaction or sets the tenant, and only it imports `pg`.
  - **A2:** Durable Objects are named only through `tenantObjectName`.
  - **A3:** KV is used only in `settings.ts`, with keys from `tenantKey`.
  - **A4:** the signing secrets are read only in `index.ts` and `auth.ts`.
  - **A5:** no tool input schema has a company or user field.

  A1 to A4 are my decisions; A5 is the bootcamp's own rule. The import rules are listed as proposed, not decided.
- **CI** (`.github/workflows/step-17-ci.yml`), on every push to this step:
  - an `architecture` job;
  - a `tests` job that typechecks, migrates the `step-17-ci` branches, runs the suite, then runs **the cross-tenant suite as its own step**.

  `step-17-retrieval.yml` still runs the retrieval question set.

### The failure the architecture check printed

To test the check, I added a deliberate driver import to `src/server.ts` (`import { Client as PgClient } from "pg";`) and ran `bash scripts/check-architecture.sh`:

```text
FAIL A1 only src/db.ts opens a transaction or sets the tenant
FAIL A1 src/server.ts:23:import { Client as PgClient } from "pg"; // DELIBERATE: a tool reaching the driver directly
Architecture check FAILED...
```

It exited with code 1. With the import removed, it prints `Architecture check passed: 5 rules.` I also gave each of A2 to A5 a purpose-made violation in a scratch copy, and each one failed.

## What I built

I added the checks a client would want before trusting this server, without adding any new tool.

- **Tests I can trust.** The suite runs in the Workers runtime and now has 514 tests. New in this step are tests for two people in the same company: they see the same orders, but my draft, my imports and my cursor are invisible to my colleague, and no tool takes a user id.
- **Evals.** I wrote 30 prompts, each with the tool I expect, and ran all of them by hand in claude.ai and in ChatGPT, as the manager and as a staff member. Claude got 28 of 30 right the first time and ChatGPT 29 of 30. Every miss was the model picking a tool whose description overlapped with the right one, so I fixed the wording and ran the prompt again.
- **Seeing what happens.** Every tool call now writes one log line and appears as named spans in a Cloudflare trace. I found a false error in my own first trace (a "socket closed" message on a call that had worked) and fixed it.
- **Architecture as the control.** `ARCHITECTURE.md` lists 5 rules and `check-architecture.sh` fails any change that breaks one. I broke rule A1 on purpose with a driver import in a tool, and the check failed, so I know it works.
- **CI on every push.** It runs the architecture check, the type-check, the tests and the cross-tenant suite as its own step.

## Choices and why

- **Manual evals instead of the automated run.** I have Claude Pro, which does not include API credits, and the README allows a complete manual pass in both clients. I still wrote `npm run evals` so it can be run later. The cost is that my pass depends on me typing each prompt and judging each answer.
- **Fix the description, not the tool.** When Claude or ChatGPT picked the wrong tool, the cause was two descriptions that both sounded right ("any new orders?" fit `list_orders` and `list_recent_events`). I reworded the descriptions and kept all the tools. I did not remove or merge any, because the right tool was chosen every time once the wording was clear. I wrote each decision in `evals/tool-review.md`.
- **Measure before blaming flakiness.** CI failed two tests that passed on my laptop. I measured them (31 s and 40 s locally) and found the cause: GitHub runs in Azure eastus2 and my Neon database is in Singapore, and every test call opens a new connection. So I raised those two time limits and wrote the reason down. I recorded two failures I could not explain as unexplained, instead of calling them flaky.
- **Leave step 16 alone.** The false socket error exists in step 16 too, but step 16 is tagged and graded, so I fixed it in step 17 and wrote the gap into NOTES.
- **Only count a run that tests the right thing.** Some of my first runs were invalid (a draft already placed, a member who never joined, a long chat that steered the answer). I reran them in a clean state and said so in `evals/manual-pass.md`, instead of counting a pass that proved nothing.

**Who did what:** Claude wrote the code, the tests, the scripts, the CI file and the first drafts of the tables, and drafted this write-up from our session, which I reviewed and approved. I ran every one of the 30 prompts myself in both clients and judged each result. I decided which misses were my own prompt mistakes, which were real description problems, and when a run did not count. I approved every deploy and every push, and I corrected Claude when it put my Claude results under ChatGPT.

## Problems hit

- **The compatibility date.** Today's date failed every test, because the old runtime only accepts dates up to 2026-12-04. It fails outright, not with a warning. Upgrading wrangler and the Vitest plugin fixed it (see Setup).
- **A test raced the real queue.** The cron relay test cleared `published_at` to pretend a send had failed. Meanwhile the real events consumer could mark the event published, so the relay found nothing to resend (1 failure in the full run, 513/514). The test now waits until the consumer has published the event before faking the failure. After that the events file passed 4 runs of 4 and the full suite 514/514.
- **Spans in local runs.** Opening spans with `tracing.enterSpan` when the request isn't traced (local runs and Vitest) went with step 15's event tests failing about one run in three. With spans off they passed 4 of 4. `inSpan` now opens a span only when `isTraced` is true, so the spans are proven by the deployed trace, not by a test.
- **CI timed out where my laptop didn't.** The first CI run passed 458 of 460. Two tests ran out of time; neither gave a wrong answer. GitHub ran them in Azure **eastus2**, while Neon is in Singapore, and in tests every tool call opens a new Neon connection.
  - The rate-limit test makes about 26 calls in a row: about 31 s even from here, against a 30 s limit.
  - The Workflow retry test runs two full 12-month reports: about 40 s here, over 60 s in CI.

  I gave those two tests limits based on what I measured (120 s and 180 s), with a comment saying why. The live Worker doesn't have this cost, because Hyperdrive keeps connections open.
- **A false error in the logs, found through the trace.** My first live trace showed a red "TypeError: This socket has been closed." beside a `list_orders` call that succeeded. The `pg` driver fires it when the Worker closes the connection after the transaction has committed, and the error handler logged it at error level. That would send anyone reading the logs after a problem that wasn't there. Errors after closing begins are now ignored, and real connection errors are still logged; I redeployed. It has been there since step 16, which still logs it; I left step 16's code alone because it is tagged.
- **Two failures I couldn't explain.**
  - In one full run, `list_recent_events` returned SO-1221 as newest instead of SO-1223.
  - In one events-file run, the "company without a target" test failed.

  Neither came back in the next five runs or in the full suite, and I didn't find a cause, so I record them here rather than calling them flaky.
- **Known gaps:**
  - **No automated eval run yet.** I have no Claude API credits (Claude Pro doesn't include API access). `npm run evals` is written and typechecks, but has not been run; the manual pass replaces it.
  - **The spans aren't tested.** Locally nothing is traced, so they are proven only by the live trace (`trace.png`).
  - **Step 16 still logs the false socket error** (above).
  - **Events can come out of order once their numbers cross a digit boundary** (found in step 18, 9 Dec, not fixed here). `src/outbox.ts` selects `seq::text AS seq` and then sorts with `ORDER BY seq`, which Postgres reads as the text column, so seq 98 sorts after 106. `list_recent_events` can then show an older order as the newest, and an `events/poll` page smaller than the backlog can skip an event just below the boundary. It needs more than 99 (then 999...) events in the database, which this step's tests never reached. Step 18 fixes it (`ORDER BY event_outbox.seq`) and adds a test with 10- and 11-digit seq values that fails on the old query.

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security on 19 tables, `app_rw` without `BYPASSRLS` | Yes | migrations 0009 to 0019; `test/checks.test.ts`, `test/isolation.test.ts` |
| Query check (`org_id = $1` in every statement) | Yes | `test/checks.test.ts` |
| Sealed cursors, key derived from `BETTER_AUTH_SECRET` | Yes, and now tested per user (another user's cursor is refused) | `src/cursor.ts`; `test/tenancy/same-company.test.ts` |
| Cross-tenant suite | Yes, and it grew (same-company tests), and now runs as its own CI step | `test/tenancy/`; `step-17-ci.yml` |
| Retrieval question set in CI | Yes: 9 of 10 found in the top three, 2 of 2 correct abstentions, no drop against the baseline | `.github/workflows/step-17-retrieval.yml` |
| Sealed confirmation for every `destructiveHint: true` tool (HMAC, bound to company, user, tool, arguments and expiry, key from a Wrangler secret) | Yes | `src/confirm.ts`; `test/confirm.test.ts` |
| Background authority (removal and demotion mid-run) | Yes | `test/imports.test.ts`, `test/reports.test.ts`, `test/events-flow.test.ts` |
| Scopes per tool, audit log, input limits, masked logs (step 16) | Yes | `src/scopes.ts`, `src/audit.ts`, `src/log.ts`; `test/hardening.test.ts` |
| Durable Objects, Queues, Workflows, Tasks, Events (steps 11 to 15) | Yes | `src/user-state.ts`, `src/event-hub.ts`, `src/report-workflow.ts`, `src/event-queue.ts` |
| Skills over MCP (step 10) | Yes | `src/skills.ts`, `test/skills.test.ts` |

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-17-dev branches (learn-mcp-2 and
# learn-mcp-enterprise-2) and the Workers AI account id and token (see .env.example);
# .dev.vars from .dev.vars.example, with a random BETTER_AUTH_SECRET and CONFIRM_STATE_KEY
npm run db:migrate          # every tenant database
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run db:app-url -- --database HYPERDRIVE_ENTERPRISE
npm run auth:migrate:local
npm run build               # widgets into dist/, and the skills bundle
npm run typecheck
bash scripts/check-architecture.sh          # the architecture rules (CI runs this)
npm test                    # the full suite against both dev databases
npm run eval:retrieval -- --test --check   # the retrieval question set (CI runs this)
npm run evals:login         # once: sign in to the deployed server (opens the browser)
npm run evals               # needs Claude API access (ANTHROPIC_API_KEY or `ant auth login`)
npm run dev
```

## Tests

**514 tests.** The full suite, run on its own (`npm test`, 575 s) on 7 Dec 2026 against the shared and dedicated `step-17-dev` branches, passed **514 of 514** in 29 files. Step 16 had 505. I ran it again on 8 Dec 2026, alone, after the last description changes (nothing else running): **514 of 514** in 29 files, 631 s.

New or changed in this step:

| File | What it proves |
| --- | --- |
| `tenancy/same-company.test.ts` (new, 4 tests) | Admin and member of the same company see the same orders, but the cursor is sealed per user. The admin's draft is invisible to the colleague, whose `submit_draft` fails. The member's import status never shows the admin's import. No tool has a `userId` or `user_id` input |
| `observability.test.ts` (new, 5 tests) | One `tool_call` line per call, with the expected fields and only plain values. No customer, email or order reference in any log line. An unknown order logs `errorType: "error"`. `inSpan` passes values and errors through. `errorType` gives `pg_42501`, `TypeError` and `string` |
| `events-flow.test.ts` | The relay test waits for the real consumer before faking a failed send (the race above) |
| `drafts.test.ts`, `reports.test.ts` | Time limits for the two slow tests, as measured (120 s and 180 s) |

**CI:** the first run of `step-17-ci.yml` (commit `b16f969`) had the architecture job passing and the tests job at 458 of 460 (the two timeouts above). The retrieval workflow passed. I raised those two time limits and fixed the socket log; the next runs (`cb34d0f`, then `88b88bf`, run #3 in `ci.png`) passed everything: `architecture` (5 s) and `tests` (19 m 58 s), with the type-check, the 26-file suite and the 3-file cross-tenant suite each green as its own step.

## Evals

- **Automated run:** not run, because I have no Claude API credits (see Known gaps). `npm run evals` and the 30 prompts (`evals/prompts.json`) are in the repo, as the checklist asks. A complete manual pass replaces the run, as the README allows.
- **Manual pass:** all 30 prompts in both clients, first pass and final, in [`evals/manual-pass.md`](evals/manual-pass.md) (the table, the description changes and a note per prompt). Manager prompts were run as Rida and staff prompts as Hurriya. The screenshots are `evals.png`, `evals-2.png` and `evals-3.png`.

  | Client | First pass | Final |
  | --- | --- | --- |
  | claude.ai | 28 of 30 | 30 of 30 |
  | ChatGPT | 29 of 30 | 30 of 30 |

- **Claude's two misses (prompts 1 and 25), both on Sonnet 5.5.**
  - **Prompt 1** ("How much did we sell each month this year?"): Claude called `answer_business_question` and added up the totals itself, so no chart.
  - **Prompt 25** ("Make me a sales report for January to June 2026"): Claude called `answer_business_question` three times and wrote the report itself, with no task-status widget.
  - **The cause was overlapping descriptions.** `answer_business_question` sounded like a general sales tool, `get_sales_summary` also claimed ranked lists, and `generate_sales_report` described how it runs but not when to use it. I changed all three and redeployed.
  - **Final:** both pass after the change and a reconnect, on Opus 5.5 and then on Sonnet 5.5, the model that missed.
- **ChatGPT's one miss (prompt 21)**, "What's new since yesterday? Any new orders?": it called `list_orders` (an orders table) twice and never `list_recent_events`. `list_orders` also matched "any new orders". I added the "what's new since…" wording to `list_recent_events` and a pointer to it in `list_orders`, redeployed, reconnected, and it then reviewed the recent sales events.
- **Prompts that looked like misses and were not tool-choice problems:**
  - ChatGPT 2, 3 and 10 first ran in one long chat, or with a prompt typed wrongly; the code and deployment had not changed, and a clean new chat passed. Each is noted in the sheet.
  - Prompts 15 and 29 first ran in one long chat, where they couldn't test what they should (no `view_draft` call; no draft left to clear). In a new chat both passed.
  - Prompt 28 first ran against an address that had never joined, so there was nothing to confirm. Against a real member the confirmation appeared and I declined it.
  - Prompt 29 in ChatGPT shows the confirmation as two choices (Yes, discard / No, keep), where Claude showed the typed CLEAR.
- **Other connectors:** my Claude account has two other connectors with their own order tools. Claude picked Stockroom each time, but this is a real tool-choice risk.
- **Caveats:** most prompts ran in one chat per user, not one chat per prompt, so earlier answers could steer later ones. ChatGPT shows only a step label ("Opened List orders", "Worked for 12s"), not always the tool name, so a few ✅ rest on the result and the label (the sheet says which).
- **Test data left in the live company:** orders SO-1226 to SO-1231 from the write prompts and the repeated imports, a pending 2026 sales report, a monthly target of 600,000 and an unaccepted invitation.

## Client testing

On the live server (7 Dec 2026), as Rida (admin, shared company).

| Screenshot | Client | Prompt | What it shows |
| --- | --- | --- | --- |
| `claude.png` | Claude | "List my 5 most recent orders." | `list_orders` from Stockroom step 17, with the orders-table widget: 5 of 224 orders, newest SO-1224 (6 Dec). On the first try Claude asked me to pick the connector; it called the tool after "Use Stockroom step 17 for this" |
| `chatgpt.png` | ChatGPT | "List my 5 most recent orders." | The same widget and the same five orders, SO-1224 to SO-1217, 224 in total |
| `trace.png` | Cloudflare Observability | (the call above) | Trace `a3542889…`: `POST /mcp` (1.87 s), the two D1 membership checks, then `mcp.tool list_orders`, `ratelimit_run`, `db.transaction` (1.36 s) and `hyperdrive_connect` |
| `trace-logs.png` | Cloudflare Observability | (the same trace) | The logs for that trace, including its `tool_call` line, and the false socket error that led to the fix above |
| `trace-list.png` | Cloudflare Observability | | 36 traces, 36 successes and 0 errors: `POST /mcp` tool calls and the every-minute `scheduled` relay |
| `ci.png` | GitHub Actions | (push of commit `88b88bf`) | The `tests` job green, with Type-check, "Tests (unit and integration over MCP)" (11 m 42 s) and "Cross-tenant suite (tenant isolation)" (7 m 44 s) as separate steps; the `architecture` job also passed |
| `evals.png`, `evals-2.png`, `evals-3.png` | Markdown preview of `evals/manual-pass.md` | the 30 prompts | First pass and final results per client, including the ❌ rows that turned ✅ after the description changes |

**Checked against the live database:** Rida's company has 224 orders, and the five newest are SO-1224, SO-1220, SO-1219, SO-1218 and SO-1217, as both clients show.

## Reflection

- **What I learned:** a tool is only as good as its description. The same server picked the right tool on one model and the wrong one on another, and the same prompt behaved differently in a long chat and in a new one. So I now test one prompt per chat and treat the wording of a description as code that needs a test.
- **What was hard and how I got past it:** the hardest part was knowing whether a miss was the server, the model or me. I did not call things flaky. When a prompt failed I looked for the cause: a stale chat, a wrong user, a draft that no longer existed, or a real overlap between two tools. I reran each in a clean state and wrote down what I found.
- **What I will learn next on my own:** how to run the automated eval with API credits, so the 30 prompts can run after every change, and how to send the traces to an OpenTelemetry tool so I can watch more than one request.
 