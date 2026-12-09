# Step 15 notes: Events

**Live MCP URL:** https://learn-mcp-step-15.rida-naz.workers.dev/mcp

> Step 15 is on the **second Cloudflare account** (like step 14), so its address is `rida-naz.workers.dev`, with a hyphen. Its databases are in **two new Neon projects**, `learn-mcp-2` and `learn-mcp-enterprise-2` (see Setup).

## Deploy details

- **Deployed:** 6 Dec 2026 (UTC). The live version is `562e184f-3a82-4584-83e4-991f82dada12`. The first deploy, `6da0a28d-45af-4707-a4f2-dec124a28cb5`, was replaced after the first client test (see Problems hit).
- **Live migration:** `0018_event_outbox.sql` was applied to the live `step-15` branch of both new projects. I used a temporary `.env.production`, deleted straight after, and first checked that both Hyperdrive configs point at those branch hosts. A second run said "Already up to date" for both databases.
- **Hyperdrive:** `learn-mcp-step-15` (`94fd8bc6…`, `learn-mcp-2`) and `learn-mcp-step-15-enterprise` (`efc62b4b…`, `learn-mcp-enterprise-2`). Both connect as `app_rw` with caching disabled. No older step's config was touched.
- **New secret:** a fresh `BETTER_AUTH_SECRET` (32 random bytes, never shown).
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`):
  - Durable Objects `USER_STATE` (UserState) and `EVENT_HUB` (EventHub, new);
  - Workflow `SALES_REPORT` (`learn-mcp-step-15-sales-report`);
  - Queues `ORDER_IMPORTS` and `EVENTS` (new). The deploy lists producers for both, and consumers for `learn-mcp-step-15-order-imports`, `-order-imports-dlq`, `learn-mcp-step-15-events` and `-events-dlq`;
  - Cron trigger `* * * * *`, the outbox relay (new);
  - D1 `learn-mcp-step-15-auth`, KV `SETTINGS_CACHE`, Hyperdrive `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`, and `AI`.

  The upload was 5,158 KiB (1,000 KiB gzipped).
- **Live checks:**
  - `POST /mcp` without a token returns 401, with `WWW-Authenticate` pointing at the protected-resource metadata;
  - `/.well-known/oauth-protected-resource` returns 200;
  - `/.well-known/oauth-authorization-server` returns 200, with `client_id_metadata_document_supported: true`;
  - `/sign-in` returns 200.
- **Live delivery checked in the database:** after my test order SO-1224, the live outbox held its `order.created` and `sales.threshold_reached`. The production queue consumer marked them published **5.5 s and 6.8 s** after the order committed.

## Client support for Events (checked 6 Dec 2026)

- **The [extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)** shows no Events support for Claude (web, Desktop or Code).
- **ChatGPT** supports Events by **webhook only**, and only in **Work chats** on workspace plans. My ChatGPT account is on the free plan, so it can't receive them.
- **So both clients use the fallback tool `list_recent_events`**, which reads the same outbox. The real protocol (`events/list`, `events/poll`, `events/subscribe` with webhook delivery, the verification handshake and Standard Webhooks signatures) is proven by the tests.

## Setup (copied from step 14 on 6 Dec 2026)

- **Copy:** the code was copied from `step-14-tasks/` with its `package-lock.json`, and installed with `npm ci`.
- **Renamed to step 15:**
  - the Worker `learn-mcp-step-15`, `package.json`, the server version `15.0.0` and `BETTER_AUTH_URL`;
  - the test client;
  - the queues `learn-mcp-step-15-order-imports` and `-dlq`;
  - the Workflow `learn-mcp-step-15-sales-report`;
  - the CI workflow `step-15-retrieval.yml`.
- **`compatibility_date` is `2026-12-04`**, as in steps 11 to 14. The Workers runtime pinned by the lockfile (workerd 1.20261127.1) accepts dates only up to 2026-12-04, and `wrangler.jsonc` explains why. There is no `nodejs_compat` flag.
- **New Neon projects.** The old shared project had all 10 free branches in use, so steps 12 to 14 had reused the step-11 branches. For step 15 onward I created `learn-mcp-2` (shared) and `learn-mcp-enterprise-2` (dedicated) in the same region (aws-ap-southeast-1, Postgres 18):
  - I ran all 17 earlier migrations on them;
  - I copied every business row from the old live branches, and the row counts matched;
  - `step-15` is the live branch and `step-15-dev` the test branch, in both projects.
- **Its own resources, on the second account:**
  - D1 `learn-mcp-step-15-auth`, with the 3 users, 3 companies, 4 memberships and tenant tiers copied from step 14's D1;
  - KV `learn-mcp-step-15-settings`;
  - four queues: imports, events, and a dead-letter queue for each;
  - the two Hyperdrive configs.

## What changed in step 15 (facts)

- **Two events** (`src/events.ts`). One Zod schema per shape gives the type, the runtime check and the JSON Schema that `events/list` returns.
  - `order.created`: `orderId`, `total`, `currency`, `customerName`, `itemCount`, `orderedAt`. Subscribers may filter with `minTotal`.
  - `sales.threshold_reached`: `month`, `total`, `threshold`, `currency`, `orderId`.
  - Both payloads are closed schemas: no customer email, city, phone or notes, nothing about the person who made the order, and no company ID.
  - The customer name is cleaned (control and hidden characters removed, at most 120 characters).
- **Transactional outbox** (migration `0018_event_outbox.sql`, `src/outbox.ts`):
  - The new `event_outbox` table has forced row-level security. `app_rw` may only insert rows and update `published_at`.
  - `create_order` and `submit_draft` write their events **in the same transaction** as the order, under the company's order lock.
  - Each company's events get a sequence number (`seq`), committed in order, so a cursor never skips or repeats an event.
  - `sales.threshold_reached` has a unique key per company and month, so it is sent at most once a month.
- **The monthly target:** a new `monthly_sales_target` setting, set with `update_company_settings` (admins only). Setting it to 0 clears it.
- **Publishing** (`src/event-queue.ts`):
  - After the commit, each event ID goes on the `learn-mcp-step-15-events` queue with the tenant envelope (`orgId`, `userId`, `requestId`).
  - If that send fails, the tool still answers "Saved". The **cron relay** (every minute, as `service:event-relay`) resends anything still unpublished after a minute.
  - The consumer re-checks the company is open and reads the event **in the envelope's company only**, so an event ID from elsewhere finds nothing. It then hands the event to that company's EventHub and marks it published.
  - A message that keeps failing goes to the dead-letter queue.
- **The EventHub Durable Object** (`src/event-hub.ts`, one per company, named `org:<orgId>`):
  - It holds the company's webhook subscriptions.
  - It verifies each callback with the spec's challenge handshake before saving the subscription.
  - Limits: 10 subscriptions per user and 100 per company, each lasting 24 h by default and at most 7 days.
  - It **re-checks each receiver's membership in D1 at delivery** and drops a removed person's subscriptions.
  - It records each (subscription, event) pair, so a duplicate queue message is never delivered twice.
- **Webhooks** (`src/webhooks.ts`):
  - Signed with Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`), with a 5-second timeout.
  - Every callback URL is checked **at subscribe time and again at each send**: https only, port 443, no credentials, no local names, and every address the host resolves to must be public.
  - Redirects are never followed. 410 and 413 are never retried.
- **The protocol** (`src/event-methods.ts`, registered by hand with Zod schemas, because the SDK has no Events helpers yet):
  - The server advertises `io.modelcontextprotocol/events`, plus ChatGPT's plain `events` capability key.
  - It answers `events/list`, `events/poll` (a null cursor starts from now; `hasMore` and `nextPollMs` are returned), `events/subscribe` and `events/unsubscribe`.
  - `events/stream` (push) is refused as Unsupported.
- **Fallback tool `list_recent_events`** (read-only): newest first, the last 24 hours by default (up to 7 days), up to 25 a page, with a cursor. Under each event it writes a **Next:** line saying what to look up and what to offer.
- **Shared skill `respond-to-sales-events`**, with `references/example-flow.md`:
  - `order.created` → `get_order`, plus the orders table for a large sale;
  - `sales.threshold_reached` → the sales chart, then an *offer* of a report task, started only after the user's yes;
  - a duplicate `eventId` is ignored.

## What I built

Stockroom's sales server now tells clients when something happens. Every new order saves an `order.created` event in the same transaction as the order, and when a month's sales reach the company's monthly target, it saves one `sales.threshold_reached` for that month. A queue delivers each event to subscribers in the same company only, so `create_order` never waits for a client. Because Claude and my ChatGPT plan can't receive events yet, `list_recent_events` shows the same events in both and says what to do next: look up the order, show the sales chart, and offer a report only after the user agrees.

## Choices and why

- **Subscriptions in one EventHub per company, not in each user's UserState.** With one hub named `org:<orgId>`, an event means one call, and the hub checks every receiver's membership there. Kept per user, a company-wide event such as `sales.threshold_reached` would have to find and call every subscribed user's object. The cost is that one object holds every member's subscriptions, so I capped them at 10 per user and 100 per company.
- **A transactional outbox instead of sending from the tool.** The event is saved in the order's own transaction, so a rolled-back order sends nothing, a failed send loses nothing (the relay resends it), and a slow client never holds up `create_order`.
- **Numbered positions instead of timestamps for the cursor.** Each company's events get a sequence number under the order lock, so polling never skips an event or delivers the newest one twice.
- **Check the webhook URL myself, at every send.** https only, public addresses only, no redirects. I don't rely on the platform to block internal addresses.
- **Next: hints in the tool's own reply.** claude.ai didn't load the skill, so guidance every client must see goes in `list_recent_events` too.

**Who did what:** Claude wrote the code and tests and drafted these notes. I chose the per-company EventHub, asked for the new Neon projects, ran every client test, and asked for the Next: fix after Claude's first try did nothing with the events.

## Problems hit

- **Neon's 10-branch limit.** The old shared project was full, so steps 12 to 14 had shared the step-11 live branch. With my OK I made a new pair of projects for step 15 onward and copied the data across. Steps 12 to 14 stay as they were (a known gap for those steps, written here).
- **Migration 0008 revokes TRUNCATE from every role, the owner included.** Copying the data into the new projects with `TRUNCATE` failed with "permission denied", so the copy used `DELETE` in reverse foreign-key order.
- **Claude couldn't load the skill.** In the first client test Claude listed both events but said it couldn't find `respond-to-sales-events`, because claude.ai doesn't load skills over MCP. So it didn't show the chart or the report offer. I added the **Next:** line to each event in `list_recent_events` and redeployed. Then Claude showed the chart and looked up the order (`claude.png`).
- **The local queue ran in the tests too.** In the duplicate test, the local queue consumer delivered the event in the background before my own two calls, so the test checks the real rule: the subscriber gets the event **exactly once** in total, and company B never gets it.
- **A request body can't leave its Durable Object.** Reading the webhook body outside the hub failed ("Cannot perform I/O on behalf of a different Durable Object"), so the test records what each POST carried inside the hub.
- **Known gaps:**
  - **Push (`events/stream`) isn't offered.** It needs a long-lived stream per subscriber, which a stateless Worker doesn't keep.
  - **ChatGPT differs from the spec:** it uses error code -32015 and the `capabilities.events` key, and sets `webhook-id` to the event ID. The spec uses -32023 to -32027 and forbids reusing the event ID. I follow the spec and also send ChatGPT's capability key.
  - **DNS check, then fetch:** the hub checks the addresses a host resolves to, then `fetch` resolves the name again. A host that changes its answer between the two could slip through. Redirects are refused, and the check runs before every send.
  - **No dual signing while a secret changes.** A subscriber that wants a new secret unsubscribes and subscribes again.
  - **The tenant helper doesn't state its transaction isolation level** (Postgres default, read committed). The outbox is ordered by the per-company order lock, not by the isolation level.
  - **No live webhook receiver tested.** Neither of my clients receives webhooks, so webhook delivery is proven only by the tests, with a stand-in network.
  - **The live relay wasn't seen in the logs.** It logs only when it resends or fails, and the live events were published by the queue consumer within 7 s, so the relay had nothing to do.
  - **Events can come out of order once their numbers cross a digit boundary** (found in step 18, 9 Dec, not fixed here). `src/outbox.ts` selects `seq::text AS seq` and then sorts with `ORDER BY seq`, which Postgres reads as the text column, so seq 98 sorts after 106. `list_recent_events` can then show an older order as the newest, and an `events/poll` page smaller than the backlog can skip an event just below the boundary. It needs more than 99 (then 999...) events in the database, which this step's tests never reached. Step 18 fixes it (`ORDER BY event_outbox.seq`) and adds a test with 10- and 11-digit seq values that fails on the old query.

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security, `app_rw` without `BYPASSRLS` | Yes, now on 18 tables (`event_outbox` added) | migrations 0009 to 0018; `test/checks.test.ts`, `test/isolation.test.ts` |
| Query check (`org_id = $1` in every statement) | Yes, over the new outbox SQL | `test/checks.test.ts` |
| Sealed cursors, key derived from `BETTER_AUTH_SECRET` | Yes (`list_orders`); event cursors are plain positions, safe because every read is scoped by row-level security | `src/cursor.ts`, `src/outbox.ts` |
| Cross-tenant suite | Yes, and it grew | `test/tenancy/cross-tenant.test.ts` (`list_recent_events` three ways from the other company); `test/events-flow.test.ts` |
| Retrieval question set in CI | Yes | `.github/workflows/step-15-retrieval.yml` |
| Server-side confirmation for every `destructiveHint: true` tool | Yes; the new tool is read-only | `src/confirm.ts`; `test/server.test.ts` |
| Background authority | Yes: event receivers are re-checked in D1 at delivery, and a removed person is dropped. The event consumer writes only `published_at`, as the relay's service identity or the envelope's company | `test/events-flow.test.ts` |
| Durable Objects (step 11) | Yes, plus the new EventHub | `src/user-state.ts`, `src/event-hub.ts` |
| Queues: imports, idempotent consumer, DLQ (step 12) | Yes, plus the events queue and its DLQ | `src/import-queue.ts`, `src/event-queue.ts` |
| Workflows (step 13) and Tasks (step 14) | Yes | `src/report-workflow.ts`, `src/tasks.ts`, `test/reports.test.ts`, `test/tasks.test.ts` |
| Skills over MCP (step 10) | Yes, now two shared skills | `src/skills.ts`, `test/skills.test.ts` |

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-15-dev branches (learn-mcp-2 and
# learn-mcp-enterprise-2) and the Workers AI account id and token (see .env.example);
# .dev.vars from .dev.vars.example
npm run db:migrate          # every tenant database (0018_event_outbox is new in step 15)
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run db:app-url -- --database HYPERDRIVE_ENTERPRISE
npm run auth:migrate:local
npm run build               # widgets into dist/, and the skills bundle (now two skills)
npm run typecheck
npm test                    # both dev databases, the Durable Objects, the queues and the Workflow, locally
npm run eval:retrieval -- --test --check   # what CI runs
npm run dev
```

**Fresh-clone check:** a clean copy of the tagged commit (`step-15-done`) passed `npm ci`, `npm run build` (widgets and skills bundle) and `npm run typecheck`.

## Tests

**464 tests.** The full suite, run on its own (`npm test`, 485 s) on 7 Dec 2026 against the shared and dedicated `step-15-dev` branches, passed **464 of 464** in 26 files. Step 14 had 410. An earlier full run (6 Dec) passed 457 of 463: its 6 failures were older lists (tools, migrations, cross-tenant sweep, skills) that didn't yet include the new tool, migration 0018 and the new skill, fixed before this run. Two re-runs in between stopped partway (a Neon timeout, then the session ending) and printed no count.

New or changed in this step:

| File | What it proves |
| --- | --- |
| `events.test.ts` | The two descriptors and closed payload schemas; no personal-data fields; customer names cleaned; strict subscriber arguments; `minTotal` matching. |
| `webhooks.test.ts` | Signatures match the Standard Webhooks specification's own example; secrets of 24 to 64 bytes only; subscription IDs derived from person, URL, event and arguments; private, loopback, link-local and metadata addresses refused, including a public name that resolves to a private address; redirects never followed; 410 and 413 never retried; the URL checked again at send time; the verification handshake. |
| `events-flow.test.ts` | **Outbox:** `create_order` and `submit_draft` write the event in the same transaction; a rejected order writes none; the threshold fires once per month. **Protocol:** discover, list, poll exactly once, `minTotal`, error codes, push refused, bad callbacks refused. **Publishing:** the consumer hands the event to its own company's hub and marks it published; an envelope naming another company can't pull it; the relay resends as its service identity. **EventHub:** a duplicate delivered once, signed; a removed member gets nothing more; a hub serves only its own company. **Prompt 5:** event descriptions and Next: hints name only real tools, and the report waits for the user. **Prompt 6:** `list_recent_events` shows only the caller's company, pages, and refuses a bad cursor; an order in company A reaches only A's subscriber, and a duplicate queue message is ignored. |
| `skills.test.ts` | The new `respond-to-sales-events` skill is served with its example flow, is the same for every company, holds no company data, and names only real tools. |
| `checks.test.ts`, `database.test.ts`, `server.test.ts`, `tenancy/cross-tenant.test.ts` | `event_outbox` under the query and role checks (18 RLS tables); migration 0018; the new tool in the tool list; `list_recent_events` in the cross-tenant sweep; two shared skills. |

## Client testing

On the live server (6 Dec 2026), as Rida (admin, shared company).

| Screenshot | Client | Prompt | What it shows |
| --- | --- | --- | --- |
| `claude.png` | Claude | "Show me the sales events from today and do what each one suggests next." | The event's next step carried out: the sales chart widget (December: 4 orders, PKR 20,080), then `order.created` for SO-1224 looked up with `get_order` |
| `claude-2.png` | Claude | "Any new sales events in the last hour? …" (first test, before the Next: hints) | Both events received: `order.created` (SO-1224, City Mart, PKR 4,200) and `sales.threshold_reached` (PKR 20,080 against the PKR 16,880 target) |
| `chatgpt.png` | ChatGPT | "Show me the sales events from today and do what each one suggests next." | The same two events in ChatGPT, with SO-1224's details looked up |

Earlier in the same Claude chat I set the target ("What are my company's sales so far this month? Then set our monthly sales target to that total plus 1,000."): PKR 15,880 from 3 orders, target PKR 16,880. Then I created SO-1224 (10 × Red lentils 1kg at PKR 420), which took December to PKR 20,080.

**Checked against the live database** (`learn-mcp-2`, live `step-15` branch): Rida's company has currency PKR, a large-sale threshold of PKR 800,000, a monthly target of PKR 16,880, and 4 orders in December. The outbox holds SO-1224's two events, published 5.5 s and 6.8 s after the order.

### What I learned from the clients

- **Neither client receives events by itself.** Both used `list_recent_events`, which reads the same outbox as `events/poll`, so they saw the same two events, with the same IDs.
- **A skill doesn't reach every client.** claude.ai didn't load `respond-to-sales-events`, so the first try listed the events and stopped. Guidance a client must have belongs in the tool's own reply too: with the Next: line, the same question gave the chart and the order lookup.
- **The model followed the hints and changed nothing.** Claude drew the chart and looked up SO-1224 with `get_order`. No order, setting or report was created because of an event, which is what the event descriptions and hints ask for.
- **ChatGPT did the lookups by itself.** It called `get_order` and read the settings and target before answering. It also searched the web, which the task didn't need.
- **Same events, same numbers.** Both clients gave SO-1224, City Mart, PKR 4,200 and December at PKR 20,080, and the live database matches.

## Project defence (milestone 15)

<!-- Add the unlisted video link here before tagging. -->

## Reflection

- **What I learned:** An outbox saves the event with the order, so nothing is lost or sent twice.
- **What was hard and how I got past it:** Claude couldn't load the skill, so I put the next steps in the tool's own reply.
- **What I will learn next on my own:** How push delivery (`events/stream`) works with a stateless server.

