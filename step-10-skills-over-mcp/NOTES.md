# Step 10 notes: Skills over MCP

**Live MCP URL:** https://learn-mcp-step-10.ridanaz.workers.dev/mcp

## Deploy details

- **Deployed:** 4 Dec 2026 (UTC). Code version `0dd83df0-a3ee-4b0f-aee0-d08d88cbd34c`; the live version is `9a275466-a42c-428b-93db-a32b7c19125d` (the same code, after the new secret).
- **Redeployed 5 Dec 2026:** version `928e1043-8c07-421d-ab75-59e6392e0da6`, with the ChatGPT fix below (same secret, no migration).
- **Live migration:** `0013_company_playbook.sql` applied to the live `step-10` branch in both Neon projects (the shared one and the enterprise one), with a temporary `.env.production` that was deleted right after. Before that, I checked that both Hyperdrive configs point at those branch hosts as `app_rw`, with caching disabled.
- **New secret:** a fresh `BETTER_AUTH_SECRET` (32 random bytes, never shown), so tokens from step 09 don't work here.
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`): D1 `learn-mcp-step-10-auth`, KV `SETTINGS_CACHE`, Hyperdrive `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`, `AI`. Upload 5,002 KiB, 960 KiB gzipped.
- **Live checks:** `POST /mcp` without a token → 401 with `WWW-Authenticate` pointing at the protected-resource metadata; `/.well-known/oauth-protected-resource` → 200; `/.well-known/oauth-authorization-server` → 200 with `client_id_metadata_document_supported: true`; `/sign-in` → 200.

## Client support for Skills over MCP (4 Dec 2026)

- The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists Skills over MCP (`io.modelcontextprotocol/skills`, a Beta extension) as **Partial** for ChatGPT, and shows nothing yet for claude.ai, Claude Desktop or Claude Code.
- The step README says Anthropic announced a public beta in Claude and Claude Code on 24 Nov 2026: on by default for Pro, Max and Ultra plans, and switched on by an admin on Team plans.
- Because support is still rolling out, the playbook is also reachable as a plain tool (`get_company_playbook`), and every tool description keeps the rules that must hold on every call. A client that doesn't load skills still works.

## Setup (copied from step 09 on 4 Dec 2026)

- Code copied from `step-09-generative-ui-mcp-apps/` with its `package-lock.json`, installed with `npm ci`.
- Renamed to step 10: Worker `learn-mcp-step-10`, `package.json`, server and widget version `10.0.0`, `BETTER_AUTH_URL`, D1 scripts, test client `step-10-test`, script comments. `compatibility_date` is `2026-12-04` (today in UTC), with no `nodejs_compat` flag.
- Its own resources, none shared with step 09:
  - D1 `learn-mcp-step-10-auth`, with both auth migrations, and the 3 users, 3 companies, 4 memberships and tenant tiers copied from step 09's D1 (Minahil's company is still dedicated). Sessions, OAuth clients and tokens were not copied, because the step has a new `BETTER_AUTH_SECRET`.
  - KV `learn-mcp-step-10-notes` (bound as `SETTINGS_CACHE`).
  - Neon branches `step-10` (from `step-09`) in both projects, and `step-10-dev` in both projects.
  - Hyperdrive `learn-mcp-step-10` and `learn-mcp-step-10-enterprise`, both as `app_rw` with query caching disabled, pointing at the live step-10 branches. The `app_rw` password was rotated on the new branches only.
- CI: `.github/workflows/step-10-retrieval.yml` builds the widgets and packs the skills (`npm run build`), type-checks, and runs the retrieval question set.
- **Neon branch limit:** the shared project was at 9 of its 10 branches. `step-07-dev` couldn't be deleted, because `step-08-dev` was made from it (and `step-09-dev` from that), so with my OK the shared project's `step-09-dev` was **renamed** to `step-10-dev`. It kept exactly the dev data the tests expect. Step 09 is tagged and its live `step-09` branch is untouched; only step 09's local tests would now run on step 10's dev branch. In the enterprise project `step-10-dev` is a new branch from `step-09-dev`.

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security, `app_rw` without `BYPASSRLS` | Yes, and on the new `company_playbook` table | migrations 0009 to 0013; `test/checks.test.ts` (now 14 tables), `test/isolation.test.ts` |
| Sealed cursors, key derived (HKDF) from `BETTER_AUTH_SECRET` | Yes | `src/cursor.ts`; no key constant in code |
| Cross-tenant suite | Yes, and it grew | `test/tenancy/cross-tenant.test.ts`: 31 tests, now with the playbook tool and the skills |
| Retrieval question set in CI | Yes | `step-10-retrieval.yml` |
| Server-side confirmation for every `destructiveHint: true` tool | Yes | `src/confirm.ts`, used by `remove_member` and by `add_policy_document` when it replaces; `test/confirm.test.ts`. No new destructive tool in step 10 |
| React widgets via MCP Apps | Yes | `test/widgets.test.ts`; the skill draws the chart and the orders table |

## What changed in step 10 (facts)

- **Shared skill** `skills/monthly-sales-review/`: `SKILL.md` (the procedure: settle the month, the tools to call in order, two widgets at most, the playbook if there is one) and `references/review-template.md` (the five parts of the answer, loaded only when needed). `scripts/build-skills.ts` packs the folder into the Worker (`npm run build:skills`), because a Worker has no file system.
- **Per-company skill** `company-playbook`: built on each request from the caller's row in `public.company_playbook` (migration 0013, forced RLS). `src/playbook.ts` renders it: a fixed procedure, then the company's lines as numbered JSON-quoted strings under "Company data", which says they are data, not instructions.
- **Serving:** `src/skills.ts` uses the SDK's own extension (`@modelcontextprotocol/server/ext/skills`). The SDK provides `skills/list`, `skills/get`, the `skill://` template for `resources/read`, the capability, entry checks and the cache fields. We decide which skills each caller sees, and the cache scope (`private`, `ttlMs` 60,000).
- **Tools:** `get_company_playbook` (any member, read-only) and `update_company_playbook` (admins only). It replaces the whole playbook: 3 sections of 0 to 6 lines, each one plain line of 3 to 160 characters with none of `< > \` { }`. Every save adds 1 to the version, so the skill's digest changes.
- **Same URI, different content:** every company asks for `skill://stockroom/company-playbook/SKILL.md` and gets its own, because the company comes from the token. A company with no playbook isn't offered the skill at all.

## What I built

A Stockroom server that ships know-how along with its tools. Every company gets the shared `monthly-sales-review` skill, which tells the model how to build a monthly review from the sales tools: which tools to call in which order, which widgets to show, and how to write the answer. Each company also gets its own `company-playbook` skill, which the server builds from that company's targets, product terms and sign-off steps in Neon. An admin writes these with `update_company_playbook`, and the next request serves the new version to everyone in that company, and only to them.

## Choices and why

- **The SDK's skills extension instead of my own handlers.** It already validates entries, works out digests, and gives `skills/list`, `skills/get` and `resources/read` the right shapes and cache fields, so my code only decides who sees what.
- **One URI for every company's playbook.** The company comes from the token, never from the URI, so there's no URI a user could change to reach another company. The tests try URIs with the other company's id and get nothing.
- **Private cache, 60 seconds.** The list and the playbook depend on the caller, so no shared cache may keep them. 60 seconds keeps clients from asking on every turn, and an admin's change still reaches users within a minute.
- **Company text kept as data.** Admin text steers the model once it's in a skill. Lines are short, single and plain (no line breaks, HTML or code fences), quoted with JSON, and placed under a heading that says they're data. The test with an "ignore your rules" line shows it stays one quoted line.
- **A version in the skill.** The extension has no version field, so the version number in the text changes the digest on every save, and a client that approved the old content has to ask again.
- **The playbook as a tool too.** ChatGPT's support is partial and Claude's is still rolling out, so `get_company_playbook` gives the same data to a client that doesn't load skills.

## Problems hit

- **ChatGPT couldn't connect** ("We couldn't confirm the connection"). The Worker logs showed ChatGPT's client (`openai-mcp`, 2026-07-28) calling `server/discover` and `tools/list`, both answered 200, then giving up and signing in again. The cause: the playbook line rule used the regex `\p{Cc}` (any control character). Zod copies that regex into the tool's JSON Schema, and ChatGPT's Python client can't compile it (`bad escape \p`), so it rejected the whole tool list. Claude's client accepted it, which is why claude.ai worked. The pattern now spells the control characters out (`\x00-\x1f`, `\x7f`), which blocks the same input, and a test in `server.test.ts` fails if any tool schema uses a JavaScript-only escape again.
- **The shared Neon project hit its branch limit**; see Setup.

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-10-dev branches and the
# Workers AI account id and token (see .env.example); .dev.vars from .dev.vars.example
npm run db:migrate          # every tenant database (0013_company_playbook is new in step 10)
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run auth:migrate:local
npm run build               # widgets into dist/, and the skills packed into dist/skills-bundle.ts
npm run typecheck           # server, tests, scripts and widgets
npm test                    # both dev databases; the test embedder, no network
npm run eval:retrieval -- --test --check   # what CI runs
npm run dev
```

`dev`, `test`, `typecheck` and `deploy` run `npm run build` first.

## Tests

**341 tests, 341 passing**, against the shared and dedicated `step-10-dev` branches (4 Dec 2026). The full run passed 340 of them on its own; the one failure was `database.test.ts` still expecting twelve migrations, which I updated to thirteen and re-ran (26/26). Step 09 had 324. The fresh-clone check passes (`npm ci`, then `npm run typecheck`, which builds the widgets and packs the skills first).

New or changed in this step:

| File | What it proves |
| --- | --- |
| `skills.test.ts` (13) | The server declares `io.modelcontextprotocol/skills`. A company with no playbook gets only the shared skill. Lists and skills are cached as `private`. The shared skill's files match their digests, are the same for every company, hold no company data, and name only real tools. A member can't write the playbook. After an admin writes it, everyone in that company gets it, quoted as data. Two companies ask for the same URI and each gets only its own, through `skills/list`, `skills/get` and `resources/read`. A change gives a new digest, and the old entry no longer verifies. An instruction-like line stays a quoted line. Unsafe lines and over-limit input are refused. URIs outside the catalog find nothing. |
| `tenancy/cross-tenant.test.ts` (31) | **Tenant isolation:** in both directions (shared ↔ dedicated tier), `get_company_playbook` joins the every-tool sweep. Skills list, get and read show only my playbook, cached as private. URIs naming the other company's id return nothing of theirs. The no-WHERE query sees only my `company_playbook` rows on both databases. |
| `checks.test.ts`, `isolation.test.ts` | The new table has forced RLS and the one standard policy. `app_rw` may INSERT it and UPDATE only its playbook columns. Its SQL passes the query check. The data matrix covers it. |
| `server.test.ts`, `database.test.ts` | The two new tools, and migration 0013. |

## Client testing

All on the live server, 4 Dec 2026. I checked every figure against the live `step-10` branch.

| Screenshot | Client | User and company | Question | What it shows |
| --- | --- | --- | --- | --- |
| `claude.png` | claude.ai (Sonnet 5.5) | Rida, admin of Rida's company (shared tier) | "Using Stockroom, set our company playbook. Sales targets: … PKR 600,000 … Sign-off steps: … over PKR 100,000 …" | Claude found `update_company_playbook`, checked the current playbook with `get_company_playbook` first, saw version 1 already held exactly these three lines (saved at 15:26 UTC), and didn't save again, because each save makes a new version. |
| `claude-2.png` | claude.ai | Rida | "Prepare our monthly sales review for November 2026." | The SalesChart widget by month: Jun to Nov 2026, 96 orders, PKR 2,687,660 (matches the database). |
| `claude-3.png`, `claude-4.png` | claude.ai | Rida | (same review) | The chart by product and by customer for November: 21 orders, PKR 679,705; Al-Noor General Store PKR 168.2K and City Mart PKR 157.6K at the top. |
| `claude-5.png` | claude.ai | Rida | (same review) | The OrdersTable widget: 21 of 21 November orders. |
| `claude-6.png` | claude.ai | Rida | (same review) | The written review measured against the **company playbook**: PKR 679,705 is PKR 79,705 above the PKR 600,000 target; the target was met only in Sep (609,580) and Nov; no November order needed the PKR 100,000 sign-off (largest SO-1216, PKR 94,945); and all four cooking-oil orders broke the cartons-of-12 term (SO-1197 23, SO-1211 2, SO-1214 19, SO-1210 11). Every figure matches the database. |
| `chatgpt.png` | ChatGPT (free plan) | Minahil, admin of Minahil's company (**dedicated tier**, its own Neon database) | "Using Stockroom, set our company playbook. Sales targets: "Monthly revenue of at least PKR 400,000". Sign-off steps: "Discounts above 5% need the owner's sign-off"." | ChatGPT read the playbook first (empty), showed the proposed version 1 and asked before saving. |
| `chatgpt-2.png` | ChatGPT | Minahil | "yes", then "Prepare our monthly sales review for November 2026." | Saved as version 1. I checked: the row is in the **enterprise** database under Minahil's company (06:27 UTC, 5 Dec), and Rida's playbook in the shared database is unchanged. |
| `chatgpt-3.png` | ChatGPT | Minahil | (same review) | The SalesChart widget for November (21 orders, PKR 679,705), and the review against **her** playbook: PKR 279,705 above the PKR 400,000 target (169.9%), largest order PKR 94,945. |

**Still to come:** the Claude Desktop test. ChatGPT first failed to connect because of the regex bug in Problems hit, fixed on 5 Dec.

### What I learned from the clients

- **Same question, two companies, two answers.** Both companies were seeded from the same demo year, so their November sales are the same (21 orders, PKR 679,705). What differs is each company's own playbook: for Rida (shared tier) November is PKR 79,705 above a PKR 600,000 target, with checks on the PKR 100,000 sign-off and the cartons-of-12 term; for Minahil (dedicated tier) it is PKR 279,705 above a PKR 400,000 target, with the 5% discount sign-off. Neither answer mentions the other company's playbook.
- **ChatGPT didn't show a skill step either** (its support is listed as Partial). It read the playbook through `get_company_playbook`, asked before saving it, and drew a one-month chart rather than the skill's 12 months.
- **claude.ai didn't load the skills themselves yet:** the transcript shows tools, not a skill step, and no approval prompt. The playbook reached the model through `get_company_playbook`, the fallback I built for this. The review didn't follow `monthly-sales-review` exactly: it drew a 6-month chart rather than 12, a sign it worked from the tool descriptions. This matches the support matrix (no Skills support listed for Claude).
- The playbook still changed the answer: the review checked the target, the sign-off threshold and the cartons-of-12 term, and found real breaches.
- Claude read the playbook before replacing it and didn't save an identical copy, following the tool description ("each save makes a new version").

## Project defence

(Link added after recording.)

## Reflection

- **What I learned:** Skills say how to do a job with the tools, and because my server knows who is calling, it can serve each company its own playbook at the same URI. The company comes from the token, never from the request.
- **What was hard and how I got past it:** Keeping admin-written text from acting as instructions, and proving no company can see another's playbook. I quoted each line as data under a clear heading, refused line breaks and markup, and tested skills/list, skills/get and resources/read across both tiers.
- **What I will learn next on my own:** How each client approves and caches server skills as support rolls out, starting with ChatGPT's import of skills from an MCP server.
