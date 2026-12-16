# Step 11 notes: Per-user state with Durable Objects

**Live MCP URL:** https://learn-mcp-step-11.ridanaz3.workers.dev/mcp

> **Moved on 16 Dec 2026 so this step has its own Hyperdrive configs and live data.** The AI Examination Board found that steps 10 to 13 shared Hyperdrive configs, and so live data, because the first Cloudflare account had used its 10 free configs. Step 11 now runs on a fourth free account ("Rida Naz 3") with resources no other step uses:
>
> - **Hyperdrive:** `learn-mcp-step-11` (`92554fd381a345da956fd78772ae38e2`) for Neon project `learn-mcp-4`, branch `step-11`, and `learn-mcp-step-11-enterprise` (`992ee01c144e4a93ad8d21fc68262b3a`) for `learn-mcp-enterprise-4`, branch `step-11`. Both connect as `app_rw` with a fresh password and have query caching off.
> - **Neon:** both branches have exactly this step's migrations (0001 to 0014) and a copy of the live data the step used before: 440 orders in the shared project, 438 in Minahil's dedicated one. Every table's row count matched the source.
> - **Also new:** D1 `learn-mcp-step-11-auth` (users, companies and members copied from the old one), KV, and a fresh `BETTER_AUTH_SECRET`. Version `038602aa-cbcd-421f-9924-719e16f08d91`.
> - **Checked:** `POST /mcp` without a token gives 401; the protected-resource and authorization-server metadata give 200.
> - **Tested again in Claude and ChatGPT after the fix (16 Dec):** I connected the new URL in both clients, signed in as Rida and asked "my sales summary for this year". Both answered from the new branch with 208 orders and PKR 5,661,855 for 1 Jan to 16 Dec 2026, the same as a direct query on it: `claude-5.png` and `chatgpt-5.png` (rows at the end of Client testing).
> - The old URL, https://learn-mcp-step-11.ridanaz.workers.dev/mcp, still runs on the first account with its old configs. The deploy details below, and screenshots `claude.png` to `claude-4.png` and `chatgpt.png` to `chatgpt-4.png`, are from 5 Dec, on that URL.

## Deploy details

- **Deployed:** 5 Dec 2026 (UTC). Code version `84507135-fbb0-44e3-9cde-ac8d0c6a94ff`; the live version is `3002ad42-3283-49c7-a08d-307edbf5eee2` (the same code, after the new secret).
- **Live migration:** `0014_order_draft_id.sql` applied to the shared project's live `step-11` branch and to the enterprise project's live `step-10` branch (the one step 11's shared enterprise config points at), with a temporary `.env.production` that was deleted right after. Before that, I checked that both Hyperdrive configs point at those branch hosts as `app_rw`, with caching disabled.
- **Durable Object:** the first deploy created the `UserState` class (migration tag `v1`, `new_sqlite_classes`). It shows in the Cloudflare dashboard under Workers & Pages → `learn-mcp-step-11` → Bindings, and under Durable Objects.
- **New secret:** a fresh `BETTER_AUTH_SECRET` (32 random bytes, never shown), so tokens from step 10 don't work here.
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`): Durable Object `USER_STATE` (`UserState`), D1 `learn-mcp-step-11-auth`, KV `SETTINGS_CACHE`, Hyperdrive `HYPERDRIVE` (step 11's own) and `HYPERDRIVE_ENTERPRISE` (step 10's, see Problems hit), `AI`. Upload 5,021 KiB, 965 KiB gzipped.
- **Live checks:** `POST /mcp` without a token → 401 with `WWW-Authenticate` pointing at the protected-resource metadata; `/.well-known/oauth-protected-resource/mcp` → 200; `/.well-known/oauth-authorization-server` → 200 with `client_id_metadata_document_supported: true`; `/sign-in` → 200.

## Setup (copied from step 10 on 5 Dec 2026)

- Code copied from `step-10-skills-over-mcp/` with its `package-lock.json`, installed with `npm ci`.
- Renamed to step 11: Worker `learn-mcp-step-11`, `package.json`, server and widget version `11.0.0`, `BETTER_AUTH_URL`, D1 scripts, test client `step-11-test`, script comments, CI workflow `step-11-retrieval.yml`.
- **`compatibility_date` is `2026-12-04`, not the creation day.** The step was created on 2026-12-05 (UTC), but the Workers runtime refused that date: `This Worker requires compatibility date "2026-12-05", but the newest date supported by this server binary is "2026-12-04"`. Even the newest workerd that day (1.20261201.1) stops at 2026-12-04. So the step uses the newest date the runtime allows, and `wrangler.jsonc` says why. There is no `nodejs_compat` flag.
- Its own resources, none shared with step 10:
  - D1 `learn-mcp-step-11-auth`, with both auth migrations, and the 3 users, 3 companies, 4 memberships and tenant tiers copied from step 10's D1. Sessions, OAuth clients and tokens were not copied, because the step has a new `BETTER_AUTH_SECRET`.
  - KV `learn-mcp-step-11-settings` (bound as `SETTINGS_CACHE`).
  - Neon branches `step-11` (from `step-10`) and `step-11-dev` (from `step-11`) in both projects.
  - Hyperdrive `learn-mcp-step-11`, as `app_rw` with query caching disabled, pointing at the live shared `step-11` branch.
  - A Durable Object namespace for `UserState` (SQLite-backed), new in this step.
- **Neon clean-up:** with my OK, every old dev branch was deleted (`step-07-dev`, `step-08-dev` and `step-10-dev` in the shared project; `step-07-dev` to `step-10-dev` in the enterprise one). They formed a chain, so they were deleted youngest first. No live branch was touched. The shared project is now at 9 of 10 branches. Steps 07 to 10 can no longer run their tests locally; their test counts are already recorded in their NOTES and tagged.

## What changed in step 11 (facts)

- **`src/user-state.ts`:** the `UserState` Durable Object, one per signed-in user per company. It is named `org:<orgId>:user:<userId>` with step 7's `tenantObjectName`, from the verified token only (`userStateFor`). It keeps three SQLite tables: the draft, its lines, and the write calls of the last minute.
- **Draft tools in `src/server.ts`:**
  - `add_to_draft`: sets the customer, the date or the product quantities (quantity 0 removes a product). Names are checked against the company's catalog when they are added.
  - `view_draft`: shows the draft with an estimate at today's list prices and when it expires.
  - `clear_draft`: destructive, so it goes through the server-side confirmation.
  - `submit_draft`: saves the draft through the same `createOrder` as `create_order`, and clears the draft only after Neon has saved the order.
- **Idempotent submit:** migration `0014_order_draft_id.sql` adds `orders.draft_id`, with a unique index on `(org_id, draft_id)`. If the draft can't be cleared after the order is saved, a retry returns the saved order (`already_saved: true`) instead of recording a second one.
- **Rate limit:** at most 20 write-tool calls per user per minute, in a sliding window. It is checked in the shared `registerTool` wrapper for every tool whose `readOnlyHint` isn't `true`, so a new write tool can't skip it. When the limit is reached, the tool returns an error saying when to try again (in seconds and as a UTC time) and that earlier retries will be refused. If the object can't answer, the call fails closed.
- **Alarm:** every change to a draft sets a 24-hour alarm. When it fires, it clears a draft untouched for 24 hours, or re-arms itself if the draft changed since. With no requests coming in, the object leaves memory, but its storage stays and the alarm wakes it just for that job.
- **`createOrder`:** the customer and product lookups became `findCustomer` and `findProducts`, which `add_to_draft` shares.

## What I built

A Stockroom server that remembers a rep's order between messages and keeps every user to a fair pace. Each signed-in user, in each company, gets their own `UserState` Durable Object. It holds a draft order that `add_to_draft`, `view_draft`, `clear_draft` and `submit_draft` build up over several messages, and an exact count of their write calls. `submit_draft` records the draft as a real order in Neon, and can never record the same draft twice. Every write tool is limited to 20 calls per user per minute, with an error that says when to try again, and an alarm clears any draft left untouched for 24 hours.

## Choices and why

- **A Durable Object, not KV or Neon.** A rate limit has to be exact. KV can be up to a minute out of date, so two calls at the same moment could both get through. One Durable Object takes one call at a time, so its count is always right. Drafts and counters are short-lived and belong to one user, so they don't belong in Neon, which keeps the business records under row-level security.
- **Not Cloudflare's rate-limiting binding.** It is simpler, but it counts approximately and per location, and Stockroom asked for an exact limit per user.
- **The object's name comes from the token.** `org:<orgId>:user:<userId>` is built with step 7's tenant helper from the verified company and user. No tool takes a user, company or draft id, so the model can't reach anyone else's draft, and the same person in two companies has two separate drafts.
- **One check for every write tool.** The limit sits in the shared tool wrapper and applies to every tool not marked read-only, so a write tool I add later can't forget it.
- **A submit that can be retried safely.** Neon and the Durable Object can't share one transaction. So the order is saved first with its `draft_id` (unique per company), and the draft is cleared only after that. If the clear fails, a retry finds the saved order instead of recording a second one.
- **`clear_draft` asks first.** A discarded draft can't be brought back, so it goes through the same server-side confirmation as `remove_member`, not just a sentence in its description.
- **SQLite-backed storage.** The free plan offers it, and its calls are synchronous, so each check-and-count happens in one step with nothing else in between.
- **The `/mcp` handler stays stateless.** The object holds the user's own state, not an MCP session (the old McpAgent kept one object per session).

## Problems hit

- **Hyperdrive limit:** the free plan allows 10 Hyperdrive configs, and steps 06 to 10 already used all 10, so `learn-mcp-step-11-enterprise` couldn't be created. I chose to **reuse step 10's enterprise config** rather than delete step 06's (that would break a live server that may still be graded) or pay for the Workers Paid plan. What that means: **Fixed on 16 Dec 2026:** the step moved to its own configs and branches (see the note at the top).
  - Minahil's company is still on the dedicated tier, in its own Neon project; tenant isolation doesn't change, and the cross-tenant suite still runs the dedicated tier against its own dev branch.
  - Steps 10 and 11 share that one live database, so an order Minahil records through step 11 also shows in step 10. Migration 0014 was applied there too; it only adds an empty column and an index that step 10 never reads.
  - It breaks the "no resource shared with an earlier step" rule for this one binding. Later steps will hit the same limit; the fix is the Paid plan (25 configs) or one config per tier reused from here on.
- **Compatibility date:** see Setup.
- **A step 10 file was never committed.** My local `.git/info/exclude` has the rule `REVIEW-*.md` (for review reports). Git on Windows ignores case, so the rule also matched `skills/monthly-sales-review/references/review-template.md`. The live step 10 server is fine (its skill bundle was built from my folder), but the `step-10-done` commit lacks the file. The step 11 full test run caught it (`skills.test.ts` expected 2 files and found 1). **Fixed:** an exception for the template in `.git/info/exclude` (review reports stay ignored), the template committed for step 10 on its own (`a645bb1`), and `step-10-done` moved to that commit after a diff check showed nothing else in step 10 had changed.

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security, `app_rw` without `BYPASSRLS` | Yes; the new `draft_id` column is on `orders`, under the same policy | migrations 0009 to 0014; `test/checks.test.ts`, `test/isolation.test.ts` |
| Sealed cursors, key derived from `BETTER_AUTH_SECRET` | Yes | `src/cursor.ts` |
| Cross-tenant suite | Yes, and it grew | `test/tenancy/cross-tenant.test.ts`: the draft tools join the every-tool sweep, plus a Durable Object test in both directions |
| Retrieval question set in CI | Yes | `.github/workflows/step-11-retrieval.yml` |
| Server-side confirmation for every `destructiveHint: true` tool | Yes, and for the new `clear_draft` | `src/confirm.ts`: `remove_member`, `add_policy_document` (when it replaces), `clear_draft`; tested in `test/drafts.test.ts` |
| Skills over MCP (step 10) | Yes | `src/skills.ts`, `test/skills.test.ts` |

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-11-dev branches and the
# Workers AI account id and token (see .env.example); .dev.vars from .dev.vars.example
npm run db:migrate          # every tenant database (0014_order_draft_id is new in step 11)
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run db:app-url -- --database HYPERDRIVE_ENTERPRISE
npm run auth:migrate:local
npm run build               # widgets into dist/, and the skills packed into dist/skills-bundle.ts
npm run typecheck           # server, tests, scripts and widgets
npm test                    # both dev databases and the Durable Object, locally; no network
npm run eval:retrieval -- --test --check   # what CI runs
npm run dev
```

## Tests

**357 tests, 357 passing**, on their own (`npm test`, 272 s), against the shared and dedicated `step-11-dev` branches, with the Durable Object running locally (5 Dec 2026). Step 10 had 342. An earlier full run passed 356: `skills.test.ts` found one file missing from the skill (see Problems hit), and it passed after the file was copied in.

New or changed in this step:

| File | What it proves |
| --- | --- |
| `drafts.test.ts` (13) | **Naming:** the same user id in two companies gets two objects, with separate drafts and limits, and no draft tool takes a user, company or object name. **Drafts:** a draft built over three calls (customer, then products, then changes and a removal) is submitted once and cleared. Bad names are refused when added and change nothing. An incomplete draft says what is missing. A retry after a failed clear returns the same order (`already_saved`) and Neon holds one order for that draft. `clear_draft` asks first. A change that would pass 20 products is refused whole. **Rate limit:** 25 truly simultaneous calls let exactly 20 through. The window slides. Through MCP, the 21st write call gets the recoverable error while reads still work. Every write tool is limited and no read tool is. **Alarm:** a fresh draft survives and the alarm re-arms; a draft untouched for 25 hours is cleared. |
| `tenancy/cross-tenant.test.ts` | **Tenant isolation:** in both directions (shared ↔ dedicated tier), the four draft tools join the every-tool sweep. The other company's customer and product can't go on my draft. My draft is invisible to the other admin, and the same user id in the other company is a different, empty object. |
| `server.test.ts`, `database.test.ts` | The four new tools and their annotations (`clear_draft` destructive), and migration 0014. |

## Client testing

| Screenshot | Client | User and company | What I asked | What it shows |
| --- | --- | --- | --- | --- |
| `claude.png` | claude.ai (Sonnet 5.5) | Rida, Rida Naz's company (shared tier) | "Using my Stockroom connector, start a draft order for our customer City Mart with add_to_draft", then "Add 5 Sugar 1kg and 2 Black tea 950g to my draft" | Message 1 starts the draft (no products yet, expiry 24 hours later). Message 2 adds two lines, with an estimate of PKR 3,875 at list prices. |
| `claude-2.png` | claude.ai | Rida | "Change the sugar to 8, remove the black tea, and add 1 Basmati rice 5kg. Then show me my draft", then "Looks good — submit the draft" | Message 3 changes one line, removes one and adds one (estimate PKR 3,730). Message 4 runs `submit_draft`, which records **SO-1220**, dated 2026-12-05, for City Mart (Islamabad). |
| `claude-3.png` | claude.ai | Rida | "Call add_to_draft 25 times in a row, each time setting the customer to City Mart, as fast as you can…" | Claude sends the calls one after another; one of them fails. |
| `claude-4.png` | claude.ai | Rida | (the same message) | The 21st call is refused with the server's message, word for word: "Rate limit reached: each user can make at most 20 changes per minute. Nothing was changed. Try again in 2 seconds (after 07:34:45 UTC)…". Claude stops instead of retrying. |

**Checked against the live database** (the shared `step-11` branch): SO-1220 is in Rida's company, dated 2026-12-05, for City Mart (Islamabad), with Sugar 1kg ×8 at 155 and Basmati rice 5kg ×1 at 2,490. The list prices the draft estimated with (including Black tea 950g at 1,550) match the catalog. The order carries its draft's `draft_id`, and exactly one order came from a draft.

| Screenshot | Client | User and company | What I asked | What it shows |
| --- | --- | --- | --- | --- |
| `chatgpt.png` | ChatGPT | Minahil, Minahil Naz's company (dedicated tier) | "Add 3 Sugar 1kg and 1 Black tea 950g to my Stockroom draft", then "Change the black tea to 2, add 4 Basmati rice 5kg, then show me my draft with view_draft" | The draft changing over two messages: PKR 2,015, then PKR 13,525 (3 × 155 + 2 × 1,550 + 4 × 2,490), checked with `view_draft`. |
| `chatgpt-2.png` | ChatGPT | Minahil | "Looks good — submit the draft with submit_draft" | Order **SO-1218**, City Mart (Islamabad), 2026-12-05, PKR 13,525; the draft cleared after the save. |
| `chatgpt-3.png` | ChatGPT | Minahil | "Call add_to_draft 25 times in a row… tell me exactly what the server said when it refused" | 25 of 25 calls succeeded, none refused. ChatGPT made them one after another over about 3.5 minutes, roughly 7 a minute, which never reaches 20 in a minute (see below). |
| `chatgpt-4.png` | ChatGPT | Rida (shared tier), the same user as Claude | "Add 1 Sugar 1kg to my Stockroom draft with add_to_draft", sent straight after Claude's burst | Accepted: by the time I switched apps, Claude's calls had left the 60-second window. |
| `claude-5.png` | claude.ai (Sonnet 5.5), 16 Dec, **new URL** (ridanaz3) | Rida, Rida Naz's company (shared tier) | "my sales summary for this year" | After the move to its own Hyperdrive config: 208 orders and PKR 5,661,855 for 1 Jan to 16 Dec 2026, by month. These match a direct query on the new `learn-mcp-4` `step-11` branch (208 orders, PKR 5,661,855, largest order PKR 103,900), so the new config reaches the right data. |
| `chatgpt-5.png` | ChatGPT, 16 Dec, **new URL** (ridanaz3) | Rida (shared tier), the same user as Claude | "my sales summary for this year" | The sales-by-month widget (step 09) on the moved server: 2026-01-01 to 2026-12-16, 208 orders, PKR 5,661,855, the same totals as `claude-5.png` and the direct query on the new branch. |

**Checked against the live database:** SO-1218 is in Minahil's company, in her dedicated database (the enterprise project's `step-10` branch, which step 11 shares; see Problems hit). It is dated 2026-12-05, for City Mart (Islamabad), with Sugar 1kg ×3 at 155, Black tea 950g ×2 at 1,550 and Basmati rice 5kg ×4 at 2,490, and it carries its draft's `draft_id`. Claude's order from Rida's company is SO-1220 in the shared database: **the same request in two companies gave two separate orders, each numbered in its own company.**

### What I learned from the clients

- **The rate-limit error in ChatGPT: a known gap.** Neither client sends tool calls truly at the same time; both wait for each result before sending the next. ChatGPT managed about 7 calls a minute, so it can't pass a limit of 20 a minute however many calls it is asked for (`chatgpt-3.png`). Claude is faster and passed it once (`claude-4.png`, refused at call 21 with "Try again in 2 seconds"). Its calls were spread over almost a minute, though, so the window was already refilling. Handing over to ChatGPT straight after Claude's burst was too slow too (`chatgpt-4.png`). The step README expects this ("Some clients run 'parallel' calls one after another while the limit refills"), so the exact limit is proved where clients can't reach: `drafts.test.ts` sends 25 truly simultaneous calls and exactly 20 pass. **So the rate-limit error is shown in Claude only; ChatGPT shows the draft built and submitted, but not the refusal.**
- **The limit belongs to the user, not to an app or a copy of the Worker.** When Claude and ChatGPT were signed in as the same person, Claude found a line on the draft that ChatGPT had just added. That is the Durable Object doing its job: every request for `org:<orgId>:user:<userId>` reaches the same object.
- **Prompts must name the connector.** In a fresh Claude chat, "Start a draft order for City Mart" made Claude look for a real City Mart shop. "Using my Stockroom connector…" worked straight away.
- **A sign-in left open too long fails.** ChatGPT's first connection showed `invalid_signature`: the sign-in link is signed and lasts 10 minutes (Better Auth's default), and an old or changed link gets the same message. A fresh connection worked.

## Reflection

- **What I learned:** A stateless server can still remember things exactly, if the memory lives in one Durable Object per user that every copy of the Worker reaches. The object's name, taken from the token, is what keeps one user's draft away from another's.
- **What was hard and how I got past it:** Showing the rate limit in the clients, because Claude and ChatGPT send tool calls one after another, slowly enough that the window keeps refilling. I proved the exact limit with 25 truly simultaneous calls in a test, showed the refusal in Claude, and wrote down honestly why ChatGPT never reached it.
- **What I will learn next on my own:** How Durable Objects behave under heavy load, and when one object per user becomes a bottleneck, so I can choose between per-user, per-company and sharded objects.
