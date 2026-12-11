# TENANCY.md: how this server keeps companies apart

Stockroom is signing many small distributors on a shared plan and one large retailer that wants its own database. This record compares the three ways to keep tenants' data apart, says which one the server uses for which customers and why, and lists every place the server touches company data. The test results are added at the end once the cross-tenant suite exists.

Sources: the [Neon multitenancy guide](https://neon.com/docs/guides/multitenancy) and book lessons [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/) and [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/).

## 1. The three isolation models

| | Shared tables + row-level security ("pool") | A schema per company ("bridge") | A database per company, here a Neon project ("silo") |
| --- | --- | --- | --- |
| **What keeps data apart** | The `org_id` on every row, and a forced policy that compares it with the company set for this transaction. A query that forgets its filter still sees only its own company. | The schema the connection is set to. A query that forgets its filter reads whichever schema is set, so a wrong `search_path` on a pooled connection is a leak. | The database the connection opens. Another company's rows aren't there at all. |
| **Cost per company** | A few rows. | A full set of tables in the same database. | A database with its own compute. On Neon it scales to zero when idle, so a quiet company costs little, but each one is a line on the bill and a Hyperdrive config. |
| **Migrations** | One run. | One run per schema; with thousands of schemas, a half-finished run leaves companies on different versions. | One run per database. Needs a list of every tenant database and a script that runs them all and records each one's version. |
| **Noisy neighbours** | One company's heavy reports slow everyone on the same compute. Handled with per-company limits. | Same as shared: one compute. | None: each project's compute scales on its own. |
| **Backups and restore** | One backup for everyone. Restoring one company means restoring a copy and copying its rows back. | Per-schema dump is possible; point-in-time restore is still for the whole database. | Per company: Neon's point-in-time restore works on one project without touching anyone else. |
| **Export and delete** | By `org_id`, then prove zero rows remain (checked as the owner, who bypasses the policies). | Copy or drop the schema. | Dump or delete the project. |
| **Compliance and residency** | All companies in one region, under one set of keys. | Same as shared. | Each project can be created in the region the contract names, with its own access list. |
| **Scale limits** | Big shared tables need indexes that start with `org_id`. | Thousands of schemas strain Postgres's catalog. Neon's guide advises against this model for SaaS. | Connections and configs grow per company. Neon's plans include 100 (Launch) or 1,000 (Scale) projects. |

## 2. The decision

**Shared tables with forced row-level security for every company by default** (the *shared* tier). This is what steps 5 and 6 built: one Neon branch, `org_id` on every row, `ENABLE` and `FORCE ROW LEVEL SECURITY`, the company set with `set_config('app.tenant_id', $1, true)` once per transaction, and the Worker connecting as `app_rw`, which has no `BYPASSRLS`. It's the cheapest, needs one migration run, and a forgotten `WHERE` still can't leak.

**A dedicated Neon project for the *enterprise* tier.** A company moves there only for a reason we can write down (lesson 19.7): a contract that puts its data in a named region, its size slowing the shared database, or its own backup and restore schedule. A **project**, not just another database on the shared project, because Neon's point-in-time restore, region and compute are per project. That's the whole point of the tier. Our dedicated project is `learn-mcp-enterprise`.

**Schema per company is rejected.** It brings the migration cost of a dedicated database without its restore, region or compute benefits, and a stale `search_path` on a pooled Hyperdrive connection would leak.

**The enterprise database keeps the same guards.** It gets the same numbered migrations, the same `app_rw` role, forced row-level security, and the same `forTenant()` transaction. So the tools run the same SQL whatever the tier, and a routing bug that sent a company to the wrong database would still show it nothing, because the company set in the transaction wouldn't match any rows.

### Where the tier is recorded

A `tenant` table in the **D1 sign-in database**, beside Better Auth's `organization` table: `org_id`, `tier` (`shared` or `dedicated`), `database_binding` (the Hyperdrive binding to use) and `status` (`active` or `closed`). Neon's guide calls this the catalog or control plane: it has to be read *before* the router knows which business database to open, so it can't live in one of them. It's account data about the company, not business data, so it fits D1's "auth only" rule. The membership check that already runs on every request becomes one query that also reads this row.

- `database_binding` is only ever compared against the bindings declared in `cloudflare.config.ts`. It never comes from a request.
- A company with no `tenant` row, or one that is `closed`, is refused with a clear message, never sent to a default database.
- A new sign-up's personal company gets a `shared` row when Better Auth creates it, and the three existing companies get theirs in a D1 migration.

### Companies in this step

| Company | Tier | Data |
| --- | --- | --- |
| Rida's company | shared | the demo year plus the orders made in step 6 |
| Hurriya's company | shared | none yet |
| Minahil's company | dedicated (`learn-mcp-enterprise`) | its own copy of the demo year, so the two tiers can be compared |

## 3. Every place the server touches company data

| Place | Today (end of step 6) | Step 7 plan |
| --- | --- | --- |
| **Token check** (`index.ts`, `requireMcpAuth`) | Signature, issuer, audience and expiry checked. The company is read only from the token's `org` claim, which is sealed in at consent. | Unchanged. |
| **Tenant context** (`tenant.ts`) | `{ userId, orgId, role }`, with the membership and role read from D1 on every request. | Becomes `{ orgId, userId, role, tier, requestId }`, still built once per request, from the same D1 query extended to the `tenant` row. |
| **Database** (`db.ts`) | One `HYPERDRIVE` binding. | A tenant router: `databaseFor(ctx)` returns the shared or the dedicated Hyperdrive connection. `forTenant()` and every tool stay the same. |
| **Tools**: `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_order`, `get_sales_summary`, `create_order` | Every query in `forTenant()`, with `org_id = $1` too. | Same, through the router. No tool takes a company or user ID (a test checks every input schema). |
| **`list_company_members`** | Reads D1 members for `tenant.orgId`, admins only. | Same, plus `list_my_companies` (names and roles, never ids) and the admin tools `invite_member` and `remove_member`, which write through Better Auth's adapter for `tenant.orgId` only. |
| **Resource** `sales-schema` and **prompt** `sales_review` | Built from the request's tenant. | Same, through the router. |
| **Page cursors** (`list_orders`) | base64url `(ordered_at, order_id)`. Row-level security stops a cursor reading another company's rows, but the cursor itself isn't tied to anyone. | Sealed with an HMAC over the company, user and a version, and refused on any mismatch (lesson 18.12, rule 4). |
| **Company settings** | None. | A `company_settings` table in each tenant database under the same policies, one row per company, no default in code (lesson 19.11). Cached in Workers KV under `tenantKey(ctx, "settings")` = `org:<orgId>:settings`, deleted on update. |
| **KV, Durable Objects, queues, Workflows, tasks, events** | None yet. | `tenantKey()`, `tenantObjectName()` and the `TenantEnvelope` type, built now and used from step 11 on. |
| **Logs** | `db_error` (code and message), `order_created` (line count), `db_connection_error`. No rows or names. | One line per tool call, refused calls included: company, user, tool, outcome and duration, never the token, inputs or results (lesson 18.12, rule 6). |
| **Company picker and consent** (`auth.ts`, `pages.ts`) | Lists only the user's memberships, and re-checks them before the company is sealed into the token. | Unchanged, plus a test on the deployed server for a user in two companies picking each in turn. |
| **Access token lifetime** | 60 minutes. Removal and demotion already take effect on the next call because of the per-request check. | Cut to 10 minutes, as in lessons 18.10 and 18.14, so a leaked token is useful for less time. |
| **Scripts** (`migrate`, `seed-company`) | Run as the owner on one branch. | `db:migrate:all` runs the numbered migrations on every tenant database and stops at the first failure. |

**Not in this step:** per-company rate limits (lesson 18.12, rule 5) need strongly consistent counters, so they arrive with Durable Objects in step 11, named with `tenantObjectName()`.

**Step 12 (queues):** every order-import message carries `tenantEnvelope(ctx)` (`orgId`, `userId`, `requestId`) from the request that started the import, never anything from the CSV. Before writing, the consumer (`src/import-queue.ts`) calls `checkEnvelope()`, so the starter's membership, the company's status and the admin role are read from D1 again for every message: a removal or demotion mid-import refuses the remaining batches. The import must exist in the envelope's company and have been started by that user, and the rows are written in one `forTenant()` transaction for that company through the router. The two new tables, `imports` and `import_rows`, carry `org_id` under the same forced row-level security. `companyDatabase()` finds a company's database without a user only to record that an import was refused, or that rows failed in the dead-letter queue; it never writes orders.

**Step 13 (Workflows):**
- **Params:** every `generate_sales_report` run takes `tenantEnvelope(ctx)` from the request that started it as its params, and its instance ID is the report ID. Nothing in the params comes from tool input except the year.
- **Database work:** every step that touches data opens one `forTenant()` transaction for the envelope's company, through the router (`src/report-workflow.ts`, with the class in `index.ts`).
- **Authority at run time:** the first step re-checks that the starter is still a member. The publish step re-checks, in D1, that the approver is **still an admin** and the starter **still a member**, right before publishing. If either has lost the right, the report ends `refused` with the reason and nothing is published.
- **Status and approval:** `get_report_status` and `approve_report` look the report up in the caller's company first (row-level security). Another company's report ID answers exactly like one that doesn't exist, and is never looked up in the Workflow engine or sent an event.
- **New table:** `sales_reports` carries `org_id` under the same forced row-level security.

**Step 14 (MCP Tasks):**
- **Task ID:** the task ID is the report's random UUID, which is also the Workflow instance ID. The task's state is read from the company's own `sales_reports` row and the engine every time, never kept in the Worker, so any copy of the Worker answers the same.
- **Ownership:** `tasks/get`, `tasks/update` and `tasks/cancel` (`src/tasks.ts`) look the task up in the caller's company first (row-level security), then check that the caller started it or is an admin. A task from another company, someone else's task seen by a member, or a made-up or malformed ID all get the same `-32602 Failed to retrieve task: Task not found`. The spec has no `tasks/list`, so nobody can list tasks.
- **Who may answer:** only the starter may answer an `input_required` task, with `tasks/update` or the fallback `confirm_sales_report`. An admin sees it as working and may cancel it, but may not answer it.
- **Authority at run time:** the answer travels to the Workflow with the answering user's ID. The "check the confirmation" step cancels the report, with the reason, if the answer isn't the starter's or if the starter is no longer a member in D1. A removed starter is refused at the door (403) before reaching `tasks/update` anyway.
- **Cancellation:** cancelling marks the row `cancelled` first, so any write the run might still make is a no-op, and then terminates the Workflow instance.

## 4. A company's life

- **Create:** signing up creates a personal company and its `tenant` row (`shared`). A company is moved to `dedicated` only by the operator, with a script and a written reason.
- **Invite:** an admin's `invite_member` records the invitation. The invitee accepts on a signed-in page of this server.
- **Work in another company:** reconnect the connector and pick the other company. No tool changes the company a token speaks for.
- **Remove:** an admin's `remove_member` deletes the membership, and the removed person's next call is refused.
- **Close:** the operator marks the `tenant` row `closed` (refusing every call and token refresh), deletes the company's OAuth tokens and consents, deletes its rows by `org_id`, and proves zero rows remain.

## 5. Limits written down

- **Invitations, with no email sent:** `invite_member` writes the invitation through Better Auth's database adapter and returns a link, which the admin passes on themselves. The link is the only way in: it expires after 48 hours, works once, is replaced by a newer invitation to the same address, and Better Auth accepts it only for a signed-in user whose account email matches the invitation.
  - **The limit:** this server can't *verify* an email address, because verifying needs an email to be sent. Email sign-ups are therefore unverified, so the check is "the account's email matches", not "the email is proven". Someone who got hold of the link *and* signed up first with the invitee's address could accept it in their place. The risk is kept small by the link being secret, short-lived and single-use, and by the admin seeing who joined (`list_company_members`).
  - **The fix,** when Stockroom adds an email sender or a company signs in through its own identity provider (single sign-on, prompt 6), is Better Auth's `requireEmailVerificationOnInvitation`, which accepts invitations only for verified addresses.
- **Removing someone** deletes their membership, plus their OAuth consent and tokens for that company. Their next request is refused, and they get no new token. Their own personal company is untouched.
- **KV is eventually consistent:** after an update, another location can serve the old cached settings for up to about 60 seconds. Admin changes are rare, and the source of truth is Neon, so we accept this.

## 6. Cross-tenant test results

`test/tenancy/` runs with `npm test`, against the two dev databases (`step-07-dev` in `learn-mcp` and in `learn-mcp-enterprise`).

[`cross-tenant.test.ts`](test/tenancy/cross-tenant.test.ts) uses two companies:
- **A**, on the shared tier, in the shared database
- **B**, on the dedicated tier, in its own Neon project

Each gets the demo year plus things only it has: a renamed customer, a new product, an order with its own reference (SO-8001 or SO-9001), its own settings and its own admin. Every attempt below runs **in both directions** (A against B, then B against A). It passes only if the attempt fails and nothing of the other company appears anywhere in the answer: not its id, names, order reference, settings or admin's email.

| Attempt | What happens | Result |
| --- | --- | --- |
| Every tool, with every option: 10 questions, 4 comparisons, 3 summary groupings, list filters set to the other company's names | Only my own data; searches for the other's names match 0 | ✅ fails to cross, both ways |
| Guessed order reference (the other's SO-8001 or SO-9001) | The same "No order … in your company" as a reference that exists nowhere | ✅ |
| A reference both companies use (SO-1001) | Shows my order, with my lines | ✅ |
| Writing tools (`create_order`, `update_company_settings`, `invite_member`) | Only my company changes; the other's orders, settings and invitations are unchanged | ✅ |
| `remove_member` with the other company's admin's email | Same answer as an unknown email; they are untouched | ✅ |
| Resource URIs (`stockroom://schema/<other id>`, `?org=`, `stockroom://orders/<ref>`) | Refused; only `stockroom://schema` exists, and it shows my counts | ✅ |
| Prompt `sales_review` | Takes no company; nothing of the other's | ✅ |
| KV keys: a value planted under the other company's `org:<id>:settings` | Never returned to me; my reads come from my own key; my keys all start with `org:<my id>:` | ✅ |
| A query with its `WHERE` removed, as `app_rw`, on every business table of **both** databases | My own database: only my rows. The other database (a routing mistake): no rows at all | ✅ |
| The other company's `list_orders` cursor | Refused (sealed to company and user) | ✅ |
| Switching to the other company (`set-active`, or picking it in the sign-in flow) | Refused, and no token ever carries it | ✅ |
| A tool argument `org_id: <other id>`, on every tool | Refused by every tool's strict input schema | ✅ |
| Access after removal: a member of B is removed by B's admin | Next request 403, the refresh gets no token, can't pick B again | ✅ |

**Result: 37 of 37 pass** (25 in `cross-tenant.test.ts`, 12 in `roles-and-tokens.test.ts`, the step 4 role and token tests moved here). The whole project: 231 tests.

**Does the suite catch a real leak?** Two bugs were planted, then removed:

| Planted bug | Caught by |
| --- | --- |
| The settings cache key without the company (`"settings"` instead of `org:<id>:settings`) | The KV test, in both directions |
| The router ignoring the company's binding, sending everyone to the shared database | 4 tests: the tool sweep, the shared-reference test, the writing tools and access after removal |

6 tests failed with the bugs in, and all pass with them out.
