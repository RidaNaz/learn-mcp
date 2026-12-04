# Step 06 notes: Production data tools on Neon (Hyperdrive, writes and row-level security)

**Live MCP URL:** `https://learn-mcp-step-06.ridanaz.workers.dev/mcp`

Deployed 3 Dec 2026 (version `c47b9bcf`; redeployed as `3e6268ff` with the paging-cursor fix, problem 5 below). Before the first deploy:
- migrations 0008–0009 ran cleanly on the live Neon branch `step-06`;
- the Hyperdrive config was created with caching off;
- a new `BETTER_AUTH_SECRET`, not reused from step 05, was uploaded with the deploy (`--secrets-file`, file deleted afterwards).

The Worker has no database secret: Hyperdrive holds the connection. Live checks:
- `/mcp` without a token → 401 with `WWW-Authenticate`
- metadata, JWKS and the sign-in, company and consent pages → 200
- CIMD is advertised

The step 05 sales server, made ready for paying clients:
- it reaches Neon through **Cloudflare Hyperdrive** with the standard `pg` driver;
- it connects as a **least-privilege role** that can't skip row-level security;
- it can **page through orders**, **summarise sales** and **record a new order** in one transaction;
- **Postgres itself** keeps each company's rows apart, with forced row-level security.

The proof is a query check, a role check and a data matrix, plus three planted bugs that the checks had to catch.

## What I built

| Piece | What it is |
| --- | --- |
| Neon branches | **`step-06`** (live, created from `step-05`) and **`step-06-dev`** (a child of `step-06`, for tests and experiments). Step 05's branches are untouched. Migrations 0008–0009 ran cleanly on both. |
| Hyperdrive config `learn-mcp-step-06` | In front of the live `step-06` branch, as `app_rw`, **caching disabled**. Created by `npm run db:app-url:prod -- --create-hyperdrive`, which sets a fresh random password and prints only the id. The id is in `wrangler.jsonc` (an id isn't a secret: only my account's Workers can use it). |
| D1 `auth-step-06` | This step's own auth database, with the step 05 test users, accounts, companies and members copied in (13 rows). Sessions, OAuth clients, consents and keys start fresh. |
| Migration `0008_app_rw_role.sql` | The connector role **`app_rw`**: `SELECT` on the business tables, `INSERT` on `orders` and `order_items` only. It has `NOBYPASSRLS`, no `UPDATE`, `DELETE` or `TRUNCATE`, and no schema rights. `TRUNCATE` is revoked from every role, the owner included. Step 5's `app_reader` is dropped on this branch only. |
| Migration `0009_row_level_security.sql` | `ENABLE` + `FORCE ROW LEVEL SECURITY` on all 10 tables with `org_id`. The 6 tables `app_rw` can read get a policy with `USING` and `WITH CHECK (org_id = current_setting('app.tenant_id', true))`. Step 5's intermediate tables are forced with no policy, so they show no rows at all. |
| `src/db.ts` | The only door to the database. `salesDb(env.HYPERDRIVE.connectionString).forTenant(tenant, work)` opens a transaction (`READ ONLY` for read tools), runs `set_config('app.tenant_id', $1, true)` with the company from the verified token, runs the work, then commits or rolls back. |
| `list_orders` | Newest first, with filters for period, part of a customer name and part of a product name. Pages of 1–25 with an opaque keyset cursor, plus `matching` (the total that match). |
| `get_order` | One order and its lines, by reference (`SO-1042`). |
| `get_sales_summary` | Totals by month, product or customer for a period, plus overall orders and revenue. Reuses the step 5 questions. |
| `create_order` | The one write. An existing customer and 1–20 existing products with quantities. One transaction: lookups, the next `SO-` number (under a per-company lock), the order, and every line priced at **today's list price, copied inside the database**. |
| Kept from step 5 | `describe_schema`, `answer_business_question`, `compare_designs`, `list_company_members`, resource `stockroom://schema`, prompt `sales_review`. All now run through `forTenant()`. |

### How a request is answered

```text
Claude / ChatGPT ──Bearer token──▶ /mcp (Worker)
   1. requireMcpAuth: signature, issuer, audience, expiry           (step 04)
   2. resolveTenant: is this user still in the token's company? D1  (step 04)
   3. the tool calls forTenant(tenant, work):
        BEGIN [READ ONLY]
        SELECT set_config('app.tenant_id', <orgId from the token>, true)   ← this transaction only
        the tool's fixed SQL, which still says org_id = $1                  ← lock 1: the code
        (Postgres adds the policy: org_id = current_setting(...))          ← lock 2: the database
        COMMIT   (or ROLLBACK on any error: nothing half-saved)
   4. Hyperdrive (pooled, caching OFF) ──▶ Neon branch step-06, as app_rw
```

## Choices and why

| Choice | Why |
| --- | --- |
| **Hyperdrive + `pg` 8.23.1** instead of Neon's HTTP driver | The stack guide's choice from step 6, recommended by both Cloudflare and Neon. Hyperdrive keeps warm connections next to the database, so each tool call skips the TCP + TLS + auth setup to Neon, and many concurrent calls don't exhaust Neon's connections. `forTenant` also needs a real interactive transaction (set the company, then run queries), which a TCP driver gives naturally. Neon's serverless driver stays only in the Node scripts and tests (dev dependency), never through Hyperdrive. |
| **Hyperdrive query caching OFF** | A cache keys an answer by the SQL text and its parameters. It doesn't see the transaction's `app.tenant_id`, so a cached answer from one company could be served to another (book lesson 19.9). Every query also names `$1`, but caching is still off: rows from a database that enforces isolation must never be replayed by something that doesn't. |
| **Two roles** | The owner (Neon's `neondb_owner`, which has `BYPASSRLS`) runs migrations and seeding from git-ignored files on my machine only. The Worker only ever has `app_rw`, which can't skip the policies, change the schema or truncate. |
| **`FORCE` on every table** | Without `FORCE`, a table's owner skips its own policies. Forcing means no role we might connect as gets around them by accident. |
| **`set_config(..., true)`**, the `true` meaning this transaction only | A pooled connection is shared by many requests. A company set for the whole connection could still be there for the next company's call. Transaction-local settings vanish at `COMMIT`/`ROLLBACK`, which the 200-round shared-connection test checks. |
| **Fail closed** | With no company set, `current_setting('app.tenant_id', true)` is `NULL`, and `org_id = NULL` is never true, so the query sees and writes nothing. |
| **`org_id = $1` kept in the SQL as well** | Two locks: a bug in the code or in a policy alone leaks nothing. It also lets the `org_id`-first indexes do the work. |
| **Keyset cursor**, not `OFFSET` | The cursor is the last row's `(ordered_at, order_id)`. It stays fast deep into the list, and a new order arriving between pages doesn't shift or repeat rows. It holds no company ID, so another company's cursor finds only the caller's own rows (tested). |
| **`create_order` takes no prices** | The price is copied from `products.list_price` inside the `INSERT … SELECT`, as designed in step 5 (`unit_price` = the price at the time of sale). The model can't invent a discount, and `.strict()` rejects a `unit_price` argument. |
| **A per-company advisory lock for the next order number** | Two orders at the same moment would otherwise both take the same `SO-` number. `pg_advisory_xact_lock` is released with the transaction (tested with two parallel calls). |
| **Only existing customers and products** | Creating customers and products is a separate, riskier write. Not-found errors suggest up to 5 close names **from the caller's company only**. |
| **One "not found" message** | Another company's order, customer or product gets exactly the same words as one that exists nowhere, so an answer never confirms that another company has it (book lesson 19.10, tested word for word). |
| **No rows in logs** | Logs record an event name, the tool and the Postgres error code and message, never rows, parameters or SQL. `order_created` logs only the number of lines. |

## Row-level security gaps closed (book lesson 19.10)

| Gap | How it's closed | Checked by |
| --- | --- | --- |
| A key that points across companies | Every foreign key includes `org_id` (step 5) | Data matrix: an order for B's customer, and a line for B's product, are both refused by the foreign key |
| "Not found" that leaks existence | One message for missing and for another company's | Data matrix: `get_order` and `create_order` replies compared word for word |
| A role that skips the policies | `app_rw` is `NOBYPASSRLS`, no superuser, no memberships | Role check |
| `SECURITY DEFINER` functions | None the connector can run. `copy_demo_company` is invoker-rights, and `EXECUTE` is revoked from it | Role check, and a `permission denied` test |
| Views that run as their owner | None the connector can read (any added later must be `security_invoker`), and no materialized views | Role check |
| `TRUNCATE` (row-level security doesn't apply to it) | Revoked from `app_rw`, `PUBLIC` and the owner, and from default privileges for new tables | Role check, and a `permission denied` test |
| Caches | Hyperdrive caching off | `wrangler hyperdrive get learn-mcp-step-06` shows `"caching": { "disabled": true }` (checked 3 Dec 2026) |
| Logs and errors | `fromDatabase()` gives the model a generic message and logs no rows | `server.test.ts` (an error naming a table doesn't reach the model) |

## The data matrix and three planted bugs (book lesson 19.12)

There are three kinds of check:
- **Query check** (`test/checks.test.ts`): reads the source. Every use of a business table needs its own company condition. No database driver or `.query(` is allowed outside `src/db.ts`. `set_config` must be transaction-local, in one place.
- **Role check** (`test/checks.test.ts`): reads the live catalog. Every table with company rows is forced. Every readable table has exactly one policy for `app_rw`, with both `USING` and `WITH CHECK` on the setting. It also checks the role's attributes, `TRUNCATE`/`UPDATE`/`DELETE` rights, `SECURITY DEFINER` functions and views.
- **Data matrix** (`test/isolation.test.ts`): companies A and B, where B has things only B has (a renamed customer, a new product, order `SO-5001`). It asks twice:
  - **In the database as `app_rw`:** no company set → 0 rows in all 6 tables. Company A set → a query with **no `WHERE`** still sees only A's rows. Writes for B, or with no company, are refused. Cross-company keys are refused. A failure halfway through a transaction leaves nothing behind. **One connection, A then B, 200 times:** each sees only its own, and between them the connection sees nothing.
  - **Through every tool as A:** all 10 questions, all 5 comparisons, the 3 summaries, every page of `list_orders`, B's cursor, the schema tool and resource. None contains B's ID, customer, product or order. `get_order` and `create_order` give the same not-found words. 25 pairs of calls from A and B at the same moment each get their own answer.

Each bug was planted alone on the dev branch, the checks were run, and the bug was removed (3 Dec 2026):

| Planted bug | Rule it breaks | Caught by |
| --- | --- | --- |
| **1. A query with no `WHERE`**: the `orders` count in `describe_schema` lost its `WHERE org_id = $1` | Lesson 19.9, the company as a parameter in every query | **The query check, and only the query check** ("uses business tables 5 times but has only 4 company conditions"). Every data matrix test **passed**: row-level security still hid B's rows, so only the query check saw the missing second lock. |
| **2. A policy without `WITH CHECK`** on `orders` | Lesson 19.8, `USING` *and* `WITH CHECK` | **The role check only.** The matrix's write test still refused A's order for B, because when a `FOR ALL` policy has no `WITH CHECK`, Postgres applies `USING` to writes too. So this bug wasn't exploitable, but it hides the rule from the reader, and the role check insists on writing it out. |
| **2b. The dangerous version: `WITH CHECK (true)`** | Same | **The role check, and the data matrix:** "can't write a row for another company" failed (A wrote `SO-7777` into B), and 3 more matrix tests then saw B's changed data. The test cleanup removed the planted row. |
| **3. A query outside `forTenant`**: `get_order` opened its own `pg` connection | Lesson 19.9, one company per transaction | **The query check** ("only src/db.ts talks to a database driver"), plus 2 order tests. With no company set, row-level security **failed closed**: the user's own order came back "not found". No leak, just a broken tool. |

What I learned from planting them:
- Bug 1 is invisible to every functional test, as in the book. That is why the query check runs on every test run.
- TypeScript did **not** catch bug 3. My first comment in `db.ts` claimed a query outside `forTenant` "can't type-check", but the plant simply opened its own connection. I corrected the comment: the query check is what enforces it.
- My first query check accepted a statement if `org_id = $1` appeared **anywhere** in it, so bug 1 (one branch of a `UNION`) would have slipped through. I made it count: each business-table reference needs its own company condition (`org_id = $1`, an `x.org_id = y.org_id` join, or an insert of `$1`).

## What changed from step 05 (carry-forward check)

- **Kept and still tested:**
  - All step 04/05 auth and tenancy tests (OAuth, CIMD, PKCE, company picker, membership re-checked in D1 on every call, forged tokens).
  - The 10 questions and 5 design comparisons, with the same figures (PKR 5,904,115, 217 orders).
- **Changed:**
  - **Connection:** Neon's HTTP driver as `app_reader` is replaced by Hyperdrive + `pg` as `app_rw`. There's no more `DATABASE_URL` secret: the Hyperdrive config holds the connection.
  - **Tools:** `answer_business_question`, `compare_designs` and `describe_schema` now run in read-only `forTenant` transactions.
- **Confirmation pattern:** step 5 retired `delete_note`'s confirmation because nothing wrote. `create_order` is not destructive (it only adds), so it uses annotations and a description that tells the model to confirm the order with the user first. Elicitation comes back for destructive and paying actions in steps 16 and 20. Calling `create_order` twice records two orders. Making it idempotent (a client key) is a step 11/12 topic.

## Problems I hit

1. **`DROP OWNED BY app_reader` is not allowed on Neon.** The owner isn't a member of `app_reader`, so migration 0008 failed and rolled back as a whole, leaving nothing half-done. Since `app_reader` owns nothing, the fix was to revoke its grants and drop the role.
2. **Local Hyperdrive in the tests.**
   - The Vitest plugin reads the binding's local connection string before Miniflare's options apply, so the config now sets `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.env`. `wrangler dev` reads the same variable from `.env` on its own.
   - `pg` is CommonJS with relative `require`s, so the tests bundle it with Vite, keeping Node built-ins external (Cloudflare's "module resolution" known issue). Wrangler bundles it itself on deploy.
3. **An unhandled "This socket has been closed" after `client.end()`.** pg's Cloudflare socket emits an error once it closes. With no listener, it surfaced as an unhandled rejection. Every connection now has an `error` listener that logs only the message.
4. **The planted-bug findings above**, which improved both a check and a code comment.
5. **Claude couldn't page (found in client testing).**
   - Asked for "the next page", Claude said *"The tool didn't return a paging cursor"*. It worked around it by fetching 10 orders and showing the last 5. ChatGPT paged correctly.
   - The cause was that `next_cursor` was only in `structuredContent`, and the text told the model to use `next_cursor` without giving its value. Claude reads the text part.
   - **Fix:** the text now ends with the cursor itself (`cursor: "…"`), and a test checks it. This is step 5's lesson again: what the model needs to act on must be in what it actually reads.

## How to run

```powershell
npm ci
# One-time: .env holds DATABASE_OWNER_URL of the step-06-dev branch (see .env.example)
npm run db:migrate        # applies db/migrations 0001-0009 (dev branch)
npm run db:app-url        # gives app_rw a password, writes the local Hyperdrive URL into .env
npm run auth:migrate:local
npm test                  # real Neon dev branch, through the local HYPERDRIVE binding
npm run dev               # wrangler dev: HYPERDRIVE connects straight to the dev branch
```

Live branch (with a temporary `.env.production` holding the step-06 owner URL, deleted afterwards):
1. `npm run db:migrate:prod`
2. `npm run db:app-url:prod -- --create-hyperdrive`, which creates `learn-mcp-step-06` with caching off and prints only its id (put the id in `wrangler.jsonc`).
3. Later, to rotate the password: `npm run db:app-url:prod -- --hyperdrive <id>`

## Tests

**145 tests, 145 passing**, against the Neon branch `step-06-dev` through the local `HYPERDRIVE` binding as `app_rw` (3 Dec 2026, about 3 minutes; the 200-round shared-connection test is most of it). Tests seed their own companies and delete them afterwards.

| File | Tests | What it proves |
| --- | --- | --- |
| `auth.test.ts` | 5 | Discovery, full OAuth flow, token works on /mcp (from step 04) |
| `security.test.ts` | 5 | PBKDF2, CIMD SSRF guard (from step 04) |
| `tenancy.test.ts` | 12 | Signed-in isolation between companies, roles, invites, forged tokens, removal and demotion (from steps 04–05) |
| `server.test.ts` | 12 | The 8 tools and their annotations (only `create_order` writes, none is destructive); strict inputs; DB errors don't leak; resource and prompt |
| `sales.test.ts` | 26 | The 10 questions and 5 comparisons, with the same figures as step 05 |
| `database.test.ts` | 16 | 9 migrations in order; constraints; cross-company foreign key; `app_rw` reads, and is refused DELETE, UPDATE, INSERT of categories/customers, TRUNCATE, the seeding function, `schema_migrations`, step 5's staging tables and CREATE TABLE |
| `orders.test.ts` | 18 | Paging visits all 217 orders exactly once; filters; `%` is not a wildcard; bad cursor and backwards period; `get_order`; summaries add up; `create_order` saves `SO-1218` at list price; parallel orders get different numbers; unknown customer or product saves nothing; a sent price, duplicate product, zero quantity, no lines or a company ID are rejected; no future dates |
| `checks.test.ts` | 10 | The query check (5) and the role check (5) |
| `isolation.test.ts` | 41 | The data matrix: 12 table checks, writes, keys, rollback, the 200-round shared connection, and 24 tool checks as company A |

## Client testing

Tested on 3 Dec 2026 against the live server (version `c47b9bcf`, and `3e6268ff` for the paging re-test), signed in as user A (admin of Rida Naz's company), in **claude.ai** (Sonnet 5.5) and **ChatGPT** (custom MCP connector). Both clients picked the right tool on their own. Every figure matches the database: 217 orders, `SO-1217` = PKR 27,970.

| Screenshot | Client | Question | Tool | What it shows |
| --- | --- | --- | --- | --- |
| [claude.png](claude.png) | Claude | Show me our 5 most recent orders. | `list_orders` (limit 5) | `SO-1217` … `SO-1213`, "of 217 total" |
| [claude-2.png](claude-2.png) | Claude | Show me the next page. *(re-tested after the fix, in a new chat, once both test orders existed)* | `list_orders` with the cursor | Orders 6–10 **of 219** (`SO-1214` … `SO-1210`): real cursor paging. Before the fix, Claude had said "the tool didn't return a paging cursor" and fetched 10 instead (problem 5) |
| [claude-3.png](claude-3.png) | Claude | Show me order SO-1217 in full. Then: Record a new order for City Mart… | `get_order` | 2 lines, unit prices as paid, total PKR 27,970; the start of the order request |
| [claude-4.png](claude-4.png) | Claude | (the confirmation) yes | none until "yes" | Claude confirmed customer, lines, date and list pricing **before** calling `create_order`, as its description asks |
| [claude-5.png](claude-5.png) | Claude | (after "yes") | `create_order` | Saved as **`SO-1219`**, 2 × 2,650 + 5 × 155 = **PKR 6,075** at list price. Claude noticed `SO-1218` was skipped (ChatGPT had just recorded it) |
| [chatgpt.png](chatgpt.png) | ChatGPT | Show me our 5 most recent orders. | `list_orders` | The same 5 orders and totals as Claude |
| [chatgpt-2.png](chatgpt-2.png) | ChatGPT | (summary) and: Show me the next page. | `list_orders` | "217 matching orders in total"; asks for page 2 |
| [chatgpt-3.png](chatgpt-3.png) | ChatGPT | (page 2) | `list_orders` with the cursor | `SO-1212` … `SO-1208`, "More pages available": **real cursor paging** |
| [chatgpt-4.png](chatgpt-4.png) | ChatGPT | Show me order SO-1217 in full. | `get_order` | Customer, email and city of the demo customer |
| [chatgpt-5.png](chatgpt-5.png) | ChatGPT | (continued) | `get_order` | Lines and total PKR 27,970 |
| [chatgpt-6.png](chatgpt-6.png) | ChatGPT | Record a new order for City Mart: 2 cooking oil 5L and 5 sugar 1kg. | none until confirmed | ChatGPT asked for confirmation first, then the user confirmed |
| [chatgpt-7.png](chatgpt-7.png) | ChatGPT | (after confirming) | `create_order` | Saved as **`SO-1218`**, PKR 6,075 |

**What I learned from the clients:**
- **Both models asked before writing.** The description of `create_order` ("confirm … with the user, and call it once per order") was enough. This isn't a guarantee: steps 16 and 20 add server-side confirmation for destructive and paying actions.
- **The per-company order number works across clients.** Two clients wrote one after the other and got `SO-1218` and `SO-1219`. Both orders stay on the live branch as test evidence.
- **Claude needed the cursor in the text** (problem 5). After the fix (`3e6268ff`), Claude paged with the cursor ([claude-2.png](claude-2.png)): orders 6–10 of 219, the total now including the two test orders.
- **Prices came only from the catalog:** Cooking oil 5L at 2,650 and Sugar 1kg at 155, as in `products.list_price`. Neither model sent or could change a price.

## Reflection

- **What I learned:** Row-level security only really protects data when it's forced, set per transaction, and proven with a data matrix and planted bugs.
- **What was hard and how I got past it:** Claude couldn't page, because the cursor was only in the structured content. Putting the cursor in the text fixed it, which was the step 05 lesson again.
- **What I will learn next on my own:** Connection pooling and Hyperdrive behaviour under load.
