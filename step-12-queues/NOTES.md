# Step 12 notes: Background work with Queues

**Live MCP URL:** https://learn-mcp-step-12.ridanaz3.workers.dev/mcp

> **Moved on 16 Dec 2026 so this step has its own Hyperdrive configs and live data.** The AI Examination Board found that steps 10 to 13 shared Hyperdrive configs, and so live data, because the first Cloudflare account had used its 10 free configs. Step 12 now runs on a fourth free account ("Rida Naz 3") with resources no other step uses:
>
> - **Hyperdrive:** `learn-mcp-step-12` (`7b0c1cb705034f80838cff9aeaab38de`) for Neon project `learn-mcp-4`, branch `step-12`, and `learn-mcp-step-12-enterprise` (`d9ef91fd4e6d475ba00e38f7d4a67fd7`) for `learn-mcp-enterprise-4`, branch `step-12`. Both connect as `app_rw` with a fresh password and have query caching off.
> - **Neon:** both branches have exactly this step's migrations (0001 to 0015) and a copy of the live data the step used before: 440 orders in the shared project, 438 in Minahil's dedicated one and the import history (1 import, 9 rows each). Every table's row count matched the source.
> - **Also new:** D1 `learn-mcp-step-12-auth` (users, companies and members copied from the old one), KV, queues, and a fresh `BETTER_AUTH_SECRET`. Version `5060837c-d597-471c-a51c-8b229f1e906a`.
> - **Checked:** `POST /mcp` without a token gives 401; the protected-resource and authorization-server metadata give 200.
> - **Tested again in Claude and ChatGPT after the fix (16 Dec):** I connected the new URL in both clients, signed in as Rida and asked "my sales summary for this year". Both answered from the new branch with 208 orders and PKR 5,661,855 for 1 Jan to 16 Dec 2026, the same as a direct query on it: `claude-3.png` and `chatgpt-3.png` (rows at the end of Client testing).
> - The old URL, https://learn-mcp-step-12.ridanaz.workers.dev/mcp, still runs on the first account with its old configs. The deploy details below, and screenshots `claude.png`, `claude-2.png`, `chatgpt.png`, `chatgpt-2.png` and the two Cloudflare queue screenshots, are from 6 Dec, on that URL.

## Deploy details

- **Deployed:** 6 Dec 2026 (UTC). Code version `3e04701c-1942-4abe-893c-35d707c1d056`; the live version is `d4e4669d-27df-473b-890c-3b756e229769` (the same code, after the new secret).
- **Live migration:** `0015_order_imports.sql` applied to the shared project's live `step-11` branch and the enterprise project's live `step-10` branch, the two branches step 12's reused Hyperdrive configs point at (see Problems hit). It used a temporary `.env.production`, deleted straight after. First I checked that both Hyperdrive configs point at those branch hosts, connect as `app_rw` and have caching disabled.
- **Queues:** `learn-mcp-step-12-order-imports` and its dead-letter queue `learn-mcp-step-12-order-imports-dlq`, created for this step. The deploy output says `Producer for learn-mcp-step-12-order-imports`, `Consumer for learn-mcp-step-12-order-imports` and `Consumer for learn-mcp-step-12-order-imports-dlq`. `wrangler queues info` and the dashboard (`cloudflare-queue-settings.png`) show `learn-mcp-step-12` as the import queue's producer and consumer, and as the dead-letter queue's consumer.
- **New secret:** a fresh `BETTER_AUTH_SECRET` (32 random bytes, never shown), so tokens from step 11 don't work here.
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`):
  - Queue `ORDER_IMPORTS`;
  - Durable Object `USER_STATE` (`UserState`);
  - D1 `learn-mcp-step-12-auth`;
  - KV `SETTINGS_CACHE`;
  - Hyperdrive `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`, both reused (see Problems hit);
  - `AI`.

  The upload was 5,049 KiB (972 KiB gzipped).
- **Live checks:**
  - `POST /mcp` without a token returns 401, with `WWW-Authenticate` pointing at the protected-resource metadata;
  - `/.well-known/oauth-protected-resource/mcp` returns 200;
  - `/.well-known/oauth-authorization-server/api/auth` returns 200, with `client_id_metadata_document_supported: true`;
  - `/sign-in` returns 200.

## Setup (copied from step 11 on 6 Dec 2026)

- **Copy:** the code was copied from `step-11-durable-objects/` with its `package-lock.json`, and installed with `npm ci`.
- **Renamed to step 12:**
  - the Worker `learn-mcp-step-12`, `package.json`, and the server and widget version `12.0.0`;
  - `BETTER_AUTH_URL`, the D1 scripts, the test client `step-12-test` and the script comments;
  - the CI workflow `step-12-retrieval.yml`.
- **`compatibility_date` is `2026-12-04`.** The step was created on 2026-12-06 (UTC), but the Workers runtime pinned by the lockfile (workerd 1.20261127.1) accepts dates only up to 2026-12-04, as in step 11. `wrangler.jsonc` explains why, and there is no `nodejs_compat` flag.
- **Its own resources:**
  - D1 `learn-mcp-step-12-auth`, with both auth migrations. The 3 users, 3 companies, 4 memberships and tenant tiers were copied from step 11's D1.
  - KV `learn-mcp-step-12-notes` (bound as `SETTINGS_CACHE`).
  - Queues `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`. The step number in the names means step 13, which copies this config, can't take this step's messages, since a queue has one consumer.
  - Neon dev branches `step-12-dev` in both projects, made from `step-11-dev`, for the tests.

## What changed in step 12 (facts)

- **`bulk_import_orders`** (company admins only; `src/server.ts`, `src/imports.ts`):
  - It takes CSV text with the header `ordered_at,customer,product,quantity`, with the columns in any order. Each row becomes one order with one line.
  - It checks the header, the size (200,000 characters, 2,000 rows) and quoting. A bad file is refused with the reason, and nothing is queued.
  - It records the import in a new `imports` table, then sends the rows to the queue in messages of 50 rows each. Every message carries the step 7 tenant envelope (`orgId`, `userId`, `requestId`) from the verified token.
  - It returns an import ID straight away, before any row is written.
  - Annotations: not read-only, not destructive (it only adds orders), not idempotent (each call is a new import). Being a write tool, it falls under step 11's rate limit.
- **The queue consumer** (`src/import-queue.ts`, the `queue()` handler in `src/index.ts`). For each message it:
  1. checks the message's shape;
  2. re-checks the envelope in D1 (`checkEnvelope`): the user who started the import must still be a member, the company open, and the user still an admin;
  3. checks that the import exists in the envelope's company, was started by that user, and is still running;
  4. writes the rows in one `forTenant()` transaction for that company, through the tenant router, so row-level security applies.

  Each failed row is recorded with a short reason: not a real date, a future date, no such customer, no such product, a bad quantity, or the wrong number of fields. If the user has been removed or demoted, the import is marked `refused` with the reason, and this message and every later one writes nothing.
- **At least once, written once.** The consumer takes the company's order lock first, then skips rows already recorded in `import_rows`, and writes the orders and their row outcomes in the same transaction. As a backstop, a unique index on `orders(org_id, import_id, import_row)` means a row can never become two orders.
- **Fewer round trips.** A batch is written in three set-based statements (all its orders, all their lines, all the row outcomes) plus two lookups, about 11 round trips to Neon whatever the row count. At first it took about 3 per row, which made a 50-row batch take over 30 seconds in the tests.
- **Retries and the dead-letter queue** (`wrangler.jsonc`):
  - **Import queue:** batches of up to 5 messages (or 5 seconds), at most 2 consumers at once so a big import can't flood Neon, and `max_retries: 3`. The consumer retries a failed message after 10, then 30, then 90 seconds.
  - **After the retries:** the message moves to the dead-letter queue. Its own consumer marks that message's rows failed ("couldn't be processed after several tries"), so the import still finishes.
  - **What is retried:** only errors that may pass, such as the database being unreachable. A malformed message, a refused user or an unknown import is acknowledged at once.
- **`get_import_status`** (read-only):
  - It reports rows imported, failed and still waiting, and the state: `running`, `finished`, `refused` or `failed`.
  - It covers only imports the caller started, in this company. Another user's or company's import ID gets the same "no import" answer as an ID that doesn't exist.
  - It lists at most 10 failed rows one by one and counts the rest by reason. "Finished" isn't stored: it's worked out when every row has an outcome.
- **Migration 0015:** the tables `imports` and `import_rows` (with `org_id`, forced row-level security and a policy for `app_rw`), plus `orders.import_id` and `orders.import_row`. The connector may read and add rows, and may change only an import's status and reason. It can't delete them, and nobody may `TRUNCATE`.
- **`src/tenant.ts`:** `companyDatabase(orgId)` finds a company's tier and database without a user. The consumers use it only to record that an import was refused, or that dead-lettered rows failed, when the user behind them may no longer be a member. It never writes orders.
- **Architecture:** `index.ts` stays the only file that uses the tenant router. It hands the consumers D1 and the router, and `router.test.ts` checks this.

### Looking ahead: file uploads

The CSV travels as text inside the tool call, so it passes through the model's context; that's why the 200,000-character limit stays. Once clients support MCP's File Uploads extension (an experimental draft, November 2026), `bulk_import_orders` would change like this:
- it would return an upload target: a pre-signed URL to Cloudflare R2 under a key `org:<orgId>:imports:<importId>.csv`, built with `tenantKey()` from the verified token;
- the client would send the file there over HTTPS, so its bytes never pass through the model;
- a queue message would then say "this file is uploaded", and the consumer would read it from R2 under the same company key, still checking the envelope and the import.

The size limit could then rise to what R2 and the consumer can handle, rather than what fits in a chat.

## What I built

A Stockroom server that loads a new customer's past orders in the background while the chat keeps answering. A company admin pastes a CSV into `bulk_import_orders`. The server checks the header and size, records the import, puts the rows on a Cloudflare Queue in batches of 50, and answers straight away with an import ID. The same Worker consumes the queue. For every batch it re-checks that the user who started the import is still an admin of that company, then writes the orders to Neon in one transaction, and records each bad row with a short reason. `get_import_status` tells the user how many rows were imported, which failed and why, and when the import is finished. Batches that keep failing are retried, then moved to a dead-letter queue, whose own consumer marks those rows failed, so no import is left waiting forever.

## Choices and why

- **A queue, not one long tool call.** Thousands of rows in one call would time out, and a failure halfway would leave half the orders saved. With a queue, the tool answers in a second, each batch is retried on its own, and at most two consumers run at once, so a big import can't flood Neon.
- **A queue, not a Workflow.** The rows are independent pieces of work with no order between them, no waits and no single job to follow step by step. That's a queue's job. A Workflow (step 13) suits one job with ordered steps.
- **Safe to deliver twice.** Queues deliver at least once, so a batch can arrive again. The consumer takes the company's order lock, skips the rows already recorded, and writes the orders and their outcomes in the same transaction, with a unique index on the import row as a backstop. A test sends one batch twice at the same moment and gets 10 orders, not 20.
- **The user is checked again for every batch, not just at the start.** An import can still be running after its user is removed or demoted, so each batch re-checks the membership and the admin role in D1 first. If the right is gone, the import stops with a reason, and the rows already written stay.
- **The company comes from the envelope, never from the file.** Each message carries the tenant envelope from the verified token. The consumer works only in that company, and the import must belong to it. A row naming another company's customer simply fails.
- **One bad row doesn't stop the import.** Each row is checked on its own and fails with a short, fixed reason, so the user can fix just those rows. Only errors that may pass, such as the database being unreachable, retry the batch.
- **A dead-letter queue that is consumed.** A dead-letter queue nobody reads keeps its messages for four days and then deletes them, and the import would never finish. Its consumer marks those rows failed instead.
- **Admins only.** A bulk import changes a company's records in one go, so only admins may start one, the same rule as the other company-wide tools. Any user can read the status of their own imports.
- **A size limit for now.** The CSV passes through the model's context, so it stays under 200,000 characters and 2,000 rows, with a clear error above that. File uploads (above) would remove that limit.

## Problems hit

- **Hyperdrive limit again.** The free plan allows 10 Hyperdrive configs, and all 10 are in use, so step 12 couldn't get its own. I chose to **reuse step 11's shared config and step 10's enterprise config** rather than delete an earlier step's config (that would break a live server that may still be graded) or pay for Workers Paid. What that means: **Fixed on 16 Dec 2026:** the step moved to its own configs and branches (see the note at the top).
  - Rida's company's live data is the shared project's `step-11` branch, shared by steps 11 and 12. Minahil's company's is the enterprise project's `step-10` branch, shared by steps 10, 11 and 12. Each company still has its own database and tier, so tenant isolation doesn't change, and the cross-tenant suite still runs the dedicated tier against its own dev branch.
  - Migration 0015 was applied to those live branches. It only adds two tables and two empty columns that steps 10 and 11 never read. An order imported through step 12 also shows in steps 10 and 11.
  - It breaks the "no resource shared with an earlier step" rule for the database. The tests still use their own `step-12-dev` branches.
- **An impossible date crashed a whole batch.** The first version checked dates with `new Date(...).toISOString()`, which throws for `2026-13-40`. The consumer treated that as a passing error and retried the whole message. The test through MCP caught it: the import never finished. Now the date is checked with `Date.parse`, and such a row just fails with "not a real date". The sample CSV in the client tests includes that row on purpose.
- **Too slow per row.** See "Fewer round trips" above. Two consumer tests timed out at 30 seconds before the change, and passed after it.
- **The consumer broke an architecture rule.** It first imported the tenant router itself, and the existing test "only index.ts uses the router" failed (378 of 379 in the first full run). I didn't loosen the rule: `index.ts` now passes the router in.
- **ChatGPT answered without calling the server the first time.** The connector wasn't turned on in that chat. ChatGPT checked the CSV itself, got rows 4 and 5 wrong (only the server knows "Nobody Traders" and "Moon cheese" don't exist), and said it had no access to `bulk_import_orders`. Those screenshots weren't kept. In a new chat with the step 12 connector on, it called both tools (`chatgpt.png`, `chatgpt-2.png`).

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security, `app_rw` without `BYPASSRLS` | Yes, and on the two new tables | migrations 0009 to 0015; `test/checks.test.ts` (16 tables with `org_id`, all forced; the grants matrix), `test/isolation.test.ts` (the data matrix now covers `imports` and `import_rows`) |
| Query check (`org_id = $1` in every statement) | Yes, and it covers the new `IMPORT_SQL` | `test/checks.test.ts` |
| Sealed cursors, key derived from `BETTER_AUTH_SECRET` | Yes | `src/cursor.ts` |
| Cross-tenant suite | Yes, and it grew | `test/tenancy/cross-tenant.test.ts`: both import tools join the every-tool sweep, plus a background import in both directions |
| Retrieval question set in CI | Yes | `.github/workflows/step-12-retrieval.yml` |
| Server-side confirmation for every `destructiveHint: true` tool | Yes (`remove_member`, `add_policy_document` when it replaces, `clear_draft`); the new tools aren't destructive | `src/confirm.ts`; `test/server.test.ts` lists the destructive tools |
| Durable Objects: drafts, the per-user rate limit, the alarm (step 11) | Yes; `bulk_import_orders` is rate limited too | `src/user-state.ts`, `test/drafts.test.ts` (the every-write-tool test now includes it) |
| Skills over MCP (step 10) | Yes | `src/skills.ts`, `test/skills.test.ts` |

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-12-dev branches and the
# Workers AI account id and token (see .env.example); .dev.vars from .dev.vars.example
npm run db:migrate          # every tenant database (0015_order_imports is new in step 12)
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run db:app-url -- --database HYPERDRIVE_ENTERPRISE
npm run auth:migrate:local
npm run build               # widgets into dist/, and the skills packed into dist/skills-bundle.ts
npm run typecheck           # server, tests, scripts and widgets
npm test                    # both dev databases, the Durable Object and the queues, locally
npm run eval:retrieval -- --test --check   # what CI runs
npm run dev                 # wrangler dev also runs the queue and its consumer locally
```

## Tests

**379 tests, 379 passing**, run on their own (`npm test`, 338 s) on 6 Dec 2026, against the shared and dedicated `step-12-dev` branches, with the queues and the Durable Object running locally. Step 11 had 357. The first full run passed 378: the router architecture test failed (see Problems hit), and it passed after the fix.

New or changed in this step:

| File | What it proves |
| --- | --- |
| `imports.test.ts` (16) | **The CSV:** columns in any order, quoted fields with commas and quotes, CRLF and blank lines. A wrong header, an empty file, too many rows and an unclosed quote are refused with the reason. Messages hold 50 rows, each with the envelope and its first row number. **Through MCP:** an admin's import goes through the real local queue to the Worker's `queue()` handler. `get_import_status` reports 2 imported and 5 failed, each with its reason, and the orders are real and readable with `get_order`. A bad file is refused at once and nothing is recorded. A member gets "only company admins can import orders". Another user's import ID looks like no import. **Idempotent:** the same message twice in a row writes each order once. Two copies at the same moment write 10 orders, not 20. The unique index refuses a second order for a row. **Authority at run time:** a user removed after the first of three batches: 50 orders, then two refused batches and an import marked `refused`. A user demoted to member: the rest is refused, and `get_import_status` shows `refused` with 50 imported and 10 not imported. **Envelope:** a message naming company B can't write A's import, a message with A's company but B's user is refused, and a row naming B's only customer fails in A. **Retries:** with the database down, the consumer retries after 10, then 90 seconds (1st and 3rd attempts), and acks a malformed message. **Dead-letter queue:** a dead message's 20 rows become failed and the import finishes (50 + 20). Replaying it changes nothing. Over 10 failures, 10 are listed and the rest counted by reason. |
| `tenancy/cross-tenant.test.ts` | **Tenant isolation:** in both directions (shared ↔ dedicated tier), the two import tools join the every-tool sweep. A background import naming the other company's customer and product finishes with that row failed and my own row imported. The other company's order count doesn't change, and it can't see my import, even with its ID. |
| `isolation.test.ts`, `checks.test.ts` | The new tables in the data matrix (no company set: no rows; company A set: only A's), forced row-level security and the policy on both, the grants (insert-only, plus only the status columns updatable), and the query check over `IMPORT_SQL`. |
| `drafts.test.ts`, `server.test.ts`, `database.test.ts` | `bulk_import_orders` is rate limited like every write tool, the two new tools and their annotations, and migration 0015. |

## Client testing

Both clients were given the same 9-row CSV, signed in as an admin: 3 good rows, plus one row each with an unknown customer, an unknown product, an impossible date, a future date, quantity 0 and a missing field.

| Screenshot | Client | User and company | Prompt | What it shows |
| --- | --- | --- | --- | --- |
| `claude.png` | claude.ai | Rida, Rida Naz's company (shared tier) | "Import these past orders for my company with bulk_import_orders: …" (the CSV) | Claude calls `bulk_import_orders` ("Import orders from a CSV"), then `get_import_status` twice ("Check an order import"), and reports "Import finished: 3 of 9 rows imported, 6 failed". |
| `claude-2.png` | claude.ai | the same chat | (no new prompt) | The 3 imported rows, and a table of the 6 failed rows (4 to 9) with the server's reasons. Claude notes that re-running the whole file would duplicate the 3 rows that succeeded. |
| `chatgpt.png` | ChatGPT (developer mode, step 12 connector) | Minahil, Minahil Naz's company (dedicated tier) | the same prompt and CSV | "Validated bulk order data and checked import status twice", "Import completed": 3 imported, 6 failed, 9 total rows. |
| `chatgpt-2.png` | ChatGPT | the same chat | (no new prompt) | The 3 imported orders, and the 6 failed rows with their reasons (customer not found, product not found, invalid date, future date, quantity, 4 fields). |
| `claude-3.png` | claude.ai (Sonnet 5.5), 16 Dec, **new URL** (ridanaz3) | Rida, Rida Naz's company (shared tier) | "my sales summary for this year" | After the move to its own Hyperdrive config: `Stockroom step 12 · get_sales_summary` draws the sales-by-month widget, 2026-01-01 to 2026-12-16, 208 orders, PKR 5,661,855. These match a direct query on the new `learn-mcp-4` `step-12` branch, so the new config reaches the right data. |
| `chatgpt-3.png` | ChatGPT, 16 Dec, **new URL** (ridanaz3) | Rida (shared tier), the same user as Claude | "my sales summary for this year" | The sales-by-month widget on the moved server: 2026-01-01 to 2026-12-16, 208 orders, PKR 5,661,855, the same totals as `claude-3.png` and the direct query on the new branch. |
| `cloudflare-queue-metrics.png` | Cloudflare dashboard | — | — | The import queue after the Claude import: 1 message ingested, 3 billable operations, a backlog of 0, and an average consumer lag of 5.75 s. |
| `cloudflare-queue-settings.png` | Cloudflare dashboard | — | — | `learn-mcp-step-12` is the queue's producer and its consumer. |

**Checked against the live databases:**
- **Rida's company** (the shared `step-11` branch): one import of 9 rows. Rows 1–3 are `imported` as **SO-1221, SO-1222, SO-1223**: Al-Noor General Store × Black tea 950g × 4 (2026-11-03), City Mart × Sugar 1kg × 10 (2026-11-05), Al-Noor General Store × Sugar 1kg × 2 (2026-11-07). Rows 4–9 are `failed`, with the reasons the screenshots show.
- **Minahil's company** (her dedicated database, the enterprise `step-10` branch): one import of 9 rows. The same three orders were imported as **SO-1219, SO-1220, SO-1221**, and the same six rows failed with the same reasons.

**The same file in two companies gave two separate sets of orders, each in its own database and numbered from its own company's last order.**

### What I learned from the clients

- Both clients first started the import and then checked its status by themselves, because `bulk_import_orders` returns at once and its description says to use `get_import_status`. Neither needed a second prompt.
- Claude added a useful warning on its own: re-running the whole file would import the 3 good rows again. That follows from the tool's description ("calling it again imports the rows again"). Re-importing the same file safely, for example with a file checksum, would be a good next improvement.
- In ChatGPT the connector has to be switched on in each chat. Without it, ChatGPT checked the CSV itself and got two rows wrong, which shows why the screenshots must show a real tool call.

## Reflection

- **What I learned:** A queue lets a tool answer in a second while the real work runs in the background, but because a message can arrive more than once, every write has to be safe to repeat, and the user's right to act has to be checked again for every batch, not just when the import starts.
- **What was hard and how I got past it:** Getting the import to finish reliably. One impossible date crashed the whole batch so it kept retrying, and writing row by row was too slow, so I rejected bad rows one at a time instead and wrote each batch in a few set-based statements. ChatGPT also answered without calling the server until I turned the connector on in the chat.
- **What I will learn next on my own:** How to make re-importing the same file safe (for example with a file checksum), and how R2 pre-signed uploads would let big files skip the model's context.
