# Step 07 notes: Multi-tenant architecture (shared and dedicated tenants)

**Live MCP URL:** `https://learn-mcp-step-07.ridanaz.workers.dev/mcp`

Deployed 3 Dec 2026 (version `833e67d9`). Before the deploy:
- migration 0010 (`company_settings`) ran cleanly on both live databases: `step-07` in `learn-mcp` (shared) and `step-07` in `learn-mcp-enterprise` (dedicated);
- the temporary `.env.production` used for that was deleted afterwards;
- a new `BETTER_AUTH_SECRET` was set as a Worker secret. It is not reused from step 06.

The Worker holds no connection string: two Hyperdrive configs hold the connections, both with caching off. Live checks:
- `/mcp` without a token returns 401 with `WWW-Authenticate`;
- the protected-resource and auth-server metadata and `/sign-in` return 200;
- CIMD is advertised.

The step 06 sales server, now serving many companies:
- **One tenant context per request:** company, user, role and tier, checked against D1 on every call.
- **A tenant router:** shared-tier companies use the shared Neon database. An enterprise company uses its own Neon project. No tool knows which tier it is on.
- **Per-company settings** in Neon, cached in KV under keys that start with the company.
- **Admin member tools.**
- **A cross-tenant test suite** that tries to reach the other company through every tool, in both directions.

The isolation-model comparison and the decision are in [TENANCY.md](TENANCY.md).

## What I built

| Piece | What it is |
| --- | --- |
| [TENANCY.md](TENANCY.md) | The decision record. It compares shared tables with row-level security, a schema per company and a database (Neon project) per company. The decision is shared plus forced RLS by default and a dedicated Neon project for the enterprise tier; schema per company is rejected. It also lists every place company data is touched, a company's life, the limits, and the test results. |
| Neon branches | **Shared**, in `learn-mcp`: `step-07` (live, from `step-06`) and `step-07-dev`. **Dedicated**, in the new project `learn-mcp-enterprise`: `step-07` (live) and `step-07-dev`. All four have migrations 0001–0010. |
| Hyperdrive | `learn-mcp-step-07` (binding `HYPERDRIVE`) in front of the shared live branch, and `learn-mcp-step-07-enterprise` (binding `HYPERDRIVE_ENTERPRISE`) in front of the dedicated one. Both connect as `app_rw` with **caching disabled**. |
| D1 `learn-mcp-step-07-auth` | This step's own sign-in database, with the step 06 users, accounts, companies and members copied in. |
| D1 migration `0002_tenant_directory.sql` | The `tenant` table: `orgId`, `tier`, `databaseBinding`, `status` and `reason`. A CHECK makes `shared` go only with `HYPERDRIVE`. A trigger gives every new company a `shared` row. |
| `src/tenant.ts` | `resolveTenant()` builds `{ orgId, userId, role, tier, databaseBinding, requestId }` once per request, from one D1 query joining `member` and `tenant`. It refuses with a reason: not a member, not set up, or closed. It also holds `tenantKey()` (`org:<orgId>:...`), `tenantObjectName()` and the `TenantEnvelope` for later steps. |
| `src/router.ts` | The only place that turns a tenant into a database. The binding name comes from the D1 row, never from a request, and must match the tier and a Hyperdrive binding the Worker has. Otherwise the call is refused with a 503, never sent to a default database. |
| `src/cursor.ts` | `list_orders` cursors are now sealed with HMAC (a key derived from the auth secret) over company, user and position. Another company's or another user's cursor is refused. |
| `src/log.ts` | One `tool_call` log line per call (request id, company, user, tool, outcome, ms), plus `mcp_refused` for refusals. It never logs the token, the inputs or the results. |
| Neon migration `0010_company_settings` | One row per company (currency, fiscal year start month, sales threshold), with ENABLE and FORCE RLS and a `tenant_isolation` policy for `app_rw`. `app_rw` can UPDATE only the setting columns. |
| `src/settings.ts` | `get_company_settings` reads from KV `org:<orgId>:settings` (5 min TTL) or from Neon. `update_company_settings` (admins only) writes Neon first, then deletes the cached entry. The first save must set all three settings. |
| `src/members.ts` | `list_my_companies` (names and roles only, and it says to reconnect to switch), plus admin-only `invite_member` and `remove_member`. Removing someone also deletes their OAuth tokens and consent for that company. You can't remove yourself or the last admin. |
| `src/auth.ts` | Access tokens now last **10 minutes**. Membership is re-checked whenever a token is issued or refreshed. |
| Scripts | `db:migrate` runs on **every** tenant database and stops at the first failure. `--database <binding>` picks one. `tenant:show` and `tenant:set` read and change a company's tier in D1. |

### Companies on the live server

| Company | Tier | Database |
| --- | --- | --- |
| Rida Naz's company | shared | `HYPERDRIVE` → `learn-mcp` / `step-07` |
| Hurriya Naz's company | shared | `HYPERDRIVE` → `learn-mcp` / `step-07` |
| Minahil Naz's company | dedicated | `HYPERDRIVE_ENTERPRISE` → `learn-mcp-enterprise` / `step-07` |

Hurriya is admin of her own company and a member of Rida's, so she tests the company picker.

### How a request is answered

```text
Claude / ChatGPT ──Bearer token (10 min)──▶ /mcp (Worker)
   1. token check: signature, issuer, audience, expiry, org claim
   2. resolveTenant: one D1 query → { orgId, userId, role, tier, databaseBinding, requestId }
        not a member / no tenant row / closed  →  refused, logged as mcp_refused
   3. databaseFor(env, ctx): the tier's Hyperdrive binding (checked), else 503
   4. the tool runs forTenant(ctx, work): BEGIN, set_config('app.tenant_id', orgId, true), SQL, COMMIT
   5. one tool_call log line: company, user, tool, outcome, ms
```

## Choices and why

| Choice | Why |
| --- | --- |
| **Shared + forced RLS by default** | It is cheapest and needs one migration run, and a forgotten `WHERE` still can't leak. |
| **A Neon *project* for enterprise, not just another database** | Point-in-time restore, region and compute are per project in Neon, and those are why a client pays for the tier. |
| **The tier lives in D1, not Neon** | The router has to know the tier *before* it opens a business database. It is account data, so it fits D1's "auth only" rule. |
| **Same role, migrations and policies in the dedicated database** | Tools run the same SQL on both tiers. If routing were ever wrong, the company set in the transaction would still match no rows. A test checks this. |
| **No switch-company tool** | A token speaks for the company picked at connect time. To work in another company, you reconnect. |
| **10-minute access tokens** | Removal already takes effect on the next call because of the per-request check. Shorter tokens also limit how long a leaked token is useful. |
| **Sealed cursors** | RLS already stopped a foreign cursor reading rows. Sealing also rejects it outright, so a cursor can't be reused across companies or users. |
| **Same "not found" / "not a member" words** | An answer never confirms that another company has an order or a member. |
| **Invitations return a link instead of an email** | The server can't send email yet, so it can't verify addresses. The link is secret, single-use and expires after 48 h. The limit and the fix are in TENANCY.md section 5. |

## Which database each company reached

Checked on the live server, 3 Dec 2026:
- **The directory:** `npm run tenant:show` (live D1) lists Rida Naz's and Hurriya Naz's companies as `shared` on `HYPERDRIVE`, and Minahil Naz's company as `dedicated` on `HYPERDRIVE_ENTERPRISE`. The reason recorded for it: "Enterprise tier: its own database, restore schedule and region".
- **The data:** Rida's company shows 219 orders, including the two step 06 test orders `SO-1218` and `SO-1219`, which exist only in the shared database. Minahil's company shows 217 and has no `SO-1219` ([claude.png](claude.png), [claude-2.png](claude-2.png)).
- **The write:** the live `company_settings` row for Rida's company, read as the owner in the shared `step-07` branch, has threshold 800,000 and `updated_by` = Rida's user id at 16:56:48 UTC, matching [claude-6.png](claude-6.png).
- **No caching:** `wrangler hyperdrive get` shows `"caching": { "disabled": true }` for both `learn-mcp-step-07` and `learn-mcp-step-07-enterprise`.
- **Logs:** every call writes a `tool_call` line with the company, user, tool and outcome (Workers Logs), so a refused call can be matched to who made it.

## What changed from step 06 (carry-forward check)

- **Kept and still tested:**
  - all step 04–06 tests: OAuth, CIMD, the company picker, forged tokens, roles, the query and role checks, and the data matrix;
  - the 10 questions and 5 comparisons, with the same figures;
  - `forTenant()` with `set_config(..., true)`, `app_rw` without `BYPASSRLS`, and forced RLS on every business table.
- **Changed:**
  - the database now comes from the tenant router instead of one fixed `HYPERDRIVE` binding;
  - the tenant context gained `tier`, `databaseBinding` and `requestId`;
  - access tokens went from 60 to 10 minutes;
  - `list_orders` cursors are sealed;
  - the role and token tests moved to `test/tenancy/`.
- **Added:** 5 tools (`list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`), D1 migration 0002, Neon migration 0010, the KV settings cache, the enterprise Neon project and its Hyperdrive config.
- **Not in this step:**
  - per-company single sign-on (optional prompt 6, skipped);
  - per-company rate limits, which need Durable Objects (step 11, named with `tenantObjectName()`).

## Problems I hit

1. **The tier script broke on Windows.** Running `npx wrangler` through a shell split the SQL into separate words. I fixed it by running Wrangler's JS file with Node directly and no shell. The first fix used `URL.pathname`, which kept `%20` from the path with spaces, so I switched to `fileURLToPath`.
2. **Saving only some settings failed.** `INSERT … ON CONFLICT` needs every NOT NULL column even when it only updates. I split it into a first-save insert (all three settings required) and an update using `COALESCE`.
3. **The privilege check errored** on tables without an `org_id` column. I fixed it with a `LEFT JOIN` on `pg_attribute`.
4. **The router test failed on a comment.** The test checks that `server.ts` never mentions the tier, and a comment did. I reworded the comment: the rule is about the file, not only the code.
5. **The first cross-tenant failures were test bugs, not leaks.** The invitation count included A's own invitations, and a failed test left B's threshold changed. I now count before and after, and restore in `finally`. The full tool sweep needed a 120 s timeout under full-suite load.
6. **An interrupted test run** left two test companies on the dev branch. I deleted them as the owner, on dev only.

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both dev branches (see .env.example)
npm run db:migrate        # every tenant database, 0001-0010
npm run db:app-url        # app_rw passwords, local Hyperdrive URLs into .env
npm run auth:migrate:local
npm test                  # both dev databases through the local Hyperdrive bindings
npm run dev
npm run tenant:show       # each company's tier and binding (live D1)
```

## Tests

**231 tests, 231 passing**, against the shared and dedicated `step-07-dev` branches (3 Dec 2026).

New or moved in this step:

| File | Tests | What it proves |
| --- | --- | --- |
| `tenancy/cross-tenant.test.ts` | 25 | Company A (shared) and B (dedicated) try to reach each other through every tool, resource, prompt, KV key, cursor and argument, in both directions. Nothing crosses. |
| `tenancy/roles-and-tokens.test.ts` | 12 | The step 04–06 role and token tests, moved here. |
| `router.test.ts` | 16 | Each tier gets its own binding; a wrong or missing binding is refused; no tool mentions the tier. |
| `company.test.ts` | 17 | Settings (admin only, first save, cache), invite and remove (last admin, self, other company). |
| `tenant.test.ts` | 20 | Tenant context, refusal reasons, `tenantKey` and envelopes. |

**Planted bugs** (then removed): a settings key without the company, and a router that sent everyone to the shared database. 6 tests failed, so the suite catches both. Details are in TENANCY.md section 6.

## Client testing

Tested on 3 Dec 2026 against the live server (version `833e67d9`) in **claude.ai** (Sonnet 5.5). Each user signed out at the step 07 `/company` page and reconnected the connector to change user or company, so several tests share one chat.

| Screenshot | Client | User and company | Question | What it shows |
| --- | --- | --- | --- | --- |
| [claude.png](claude.png) | Claude | Rida, admin, Rida Naz's company (shared) | Which company am I connected to, and what is my role? Then list my 5 most recent orders… | Rida Naz's company, admin, **219 orders**, newest `SO-1219` and `SO-1218` (the step 06 test orders) |
| [claude-2.png](claude-2.png) | Claude | Minahil, admin, Minahil Naz's company (dedicated) | Which company am I connected to? List my 5 most recent orders… | After reconnecting: Minahil Naz's company, **217 orders**, newest `SO-1217`. Claude notes the connection has switched company |
| [claude-3.png](claude-3.png) | Claude | Minahil, Minahil Naz's company | Show me the full details of order SO-1220. | `get_order` fails with "No order SO-1220 in your company". SO-1220 exists in no company, so this shows the not-found wording, not a cross-company refusal (that is claude-8.png) |
| [claude-4.png](claude-4.png) | Claude | Rida Naz's company | Show my company's settings. If none are set yet, set… | The settings already existed from an earlier run (PKR, July, 750,000), so Claude read them and made no change |
| [claude-5.png](claude-5.png) | Claude | Rida Naz's company | Show me the full details of order SO-1219. | `SO-1219`, City Mart, 2 lines, PKR 6,075: the company's own order |
| [claude-6.png](claude-6.png) | Claude | Rida, **admin**, Rida Naz's company | Change my company's sales threshold to 800000, then show the settings. | Saved: threshold **PKR 800,000**, last changed 16:56 UTC. The live row's `updated_by` is Rida's user id (checked in Neon) |
| [claude-7.png](claude-7.png) | Claude | Hurriya, **member**, Rida Naz's company | Change my company's currency to USD. | `update_company_settings` **refused**: only admins can change settings. Currency stays PKR |
| [claude-8.png](claude-8.png) | Claude | Hurriya, admin, **Hurriya Naz's company** | Which company am I connected to? Then show me the full details of order SO-1219. | After reconnecting and picking her own company: "No order SO-1219 in your company". The order she could see while working in Rida's company is now out of reach: **a cross-company request refused** |

Tested on 4 Dec 2026 in **ChatGPT** (the step 07 app, OAuth), one chat per user.

| Screenshot | Client | User and company | Question | What it shows |
| --- | --- | --- | --- | --- |
| [chatgpt.png](chatgpt.png) | ChatGPT | Rida, admin, Rida Naz's company (shared) | Which company am I connected to, and what is my role? List my 5 most recent orders and how many orders my company has. | Rida Naz's company, **Admin**, **219** orders |
| [chatgpt-2.png](chatgpt-2.png) | ChatGPT | (continued) | | Newest orders `SO-1219`, `SO-1218` (PKR 6,075 each), `SO-1217`, `SO-1216` |
| [chatgpt-3.png](chatgpt-3.png) | ChatGPT | (continued) | | `SO-1215` and the summary: Rida Naz's company, Admin, 219 orders, latest `SO-1219` |
| [chatgpt-4.png](chatgpt-4.png) | ChatGPT | Minahil, admin, Minahil Naz's company (dedicated) | Which company am I connected to? List my 5 most recent orders and how many orders my company has. | In a new chat after reconnecting: Minahil Naz's company, **Admin**, **217** orders, newest `SO-1217` |
| [chatgpt-5.png](chatgpt-5.png) | ChatGPT | (continued) | | `SO-1217` … `SO-1213` with lines and units; no `SO-1218` or `SO-1219` |
| [chatgpt-6.png](chatgpt-6.png) | ChatGPT | Minahil, Minahil Naz's company | Show me the full details of order SO-1219. | "I couldn't find order SO-1219 in your company's records": Rida's company's order is **refused** to Minahil's company |

**What I learned from the clients:**
- **The same order number means different orders in different companies.** Order numbers are counted per company, so `SO-1216` exists in both Rida's and Minahil's companies. A real cross-company test needs a number only one company has (`SO-1219`).
- **Signing out is per server.** Signing out at step 05's `/company` page left the step 07 sign-in in place, so reconnecting brought back Rida's company. Each step's Worker keeps its own sign-in.
- **ChatGPT needs the full `/mcp` URL.** My first ChatGPT app was saved with the bare Worker address. Sign-in still worked, because the OAuth metadata is served at the root, so ChatGPT showed a connected account, but every MCP request to the root got a 404 and the chat had no tools. I deleted the app and created it again with `…workers.dev/mcp`.
- **One chat, several users, confuses the model.** Claude called the refused currency change "odd" because the threshold change just before it was saved by a different user (Rida) in the same chat. The database's `updated_by` showed the server was right.

## Reflection

- **What I learned:** The tenant should be resolved once per request, and no tool should ever know which tier or database it's using.
- **What was hard and how I got past it:** My first cross-tenant failures looked like leaks but were bugs in the tests. I learned to count before and after, and to restore changes in `finally`.
- **What I will learn next on my own:** How to price and sell a dedicated tier to a real client, and what point-in-time restore costs on Neon.
