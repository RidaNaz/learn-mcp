# Architecture: the server's boundaries

Step 17 (book lesson 15.10: architecture is the control). When a coding agent
writes most of the code, nobody reads every line, so I govern the shape of the
server instead. These are its boundaries. `scripts/check-architecture.sh`
enforces each rule that a search can check, in CI on every push.

**Who changes these rules:** only I do. An agent may *propose* a rule change,
but a rule and the code it governs never change in the same commit.

## The shape in one picture

```
index.ts  (the only entry: fetch, queue, scheduled, Workflow; reads env and secrets)
  ├─ auth.ts            Better Auth + D1 (reads BETTER_AUTH_SECRET)
  ├─ tenant.ts          who the caller is (company, user, role, tier) + the naming helpers
  ├─ router.ts          which database a company uses (shared or dedicated Hyperdrive)
  ├─ db.ts              the ONLY place that talks to Postgres: one transaction per call, company set inside it
  └─ server.ts          the MCP tools, resources and prompt; gets every binding as an argument
        ├─ sales.ts, orders.ts, reports.ts, imports.ts, search.ts, …   business logic, given a `tx`
        ├─ settings.ts  the only KV user (company settings cache)
        ├─ user-state.ts, event-hub.ts   Durable Objects, named by the tenant helper
        └─ trace.ts, log.ts   spans and log lines (ids and outcomes only)
widgets/   React, bundled into ui:// pages; runs in the client's iframe, not in the Worker
```

## Rules (A1 to A4 decided by me on 7 Dec 2026; A5 is the bootcamp's own rule)

| # | Rule | Why | Checked by the script |
| --- | --- | --- | --- |
| A1 | **Only `src/db.ts` opens a database transaction and sets the tenant.** Inside `src/`, only `db.ts` may import the `pg` driver, send `BEGIN`, `COMMIT` or `ROLLBACK`, or call `set_config`. Every other file gets a `tx` from `sales.forTenant(...)` | Row-level security works only if the company is set inside the same transaction as the query. One place to get that right, and one place to review | Yes |
| A2 | **Durable Object names come only from the tenant helper.** Every `getByName` / `idFromName` call passes `tenantObjectName(...)`. `newUniqueId` is not used | An object named from tool input could be another company's object. The helper builds `org:<orgId>:user:<userId>` from the verified token | Yes |
| A3 | **KV is touched only in `src/settings.ts`, and its keys come only from `tenantKey(...)`** | A KV key without the company prefix would be shared between companies | Yes (KV calls outside `settings.ts`; a KV call in `settings.ts` whose key isn't built by `tenantKey`) |
| A4 | **Secrets are read from `env` only in `src/index.ts` and `src/auth.ts`.** `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` appear nowhere else in `src/` (comments and the type file `secrets.d.ts` aside). Other code receives a key or a sealer as an argument | Fewer places that can leak or log a secret, and a key rotation touches one file | Yes |
| A5 | **No tool takes a company or a person as input.** No input schema field is named `orgId`, `org_id`, `userId`, `user_id`, `tenantId` or `tenant_id` | The company and user come only from the verified token (AGENTS.md, Multi-tenancy) | Yes (a search of the schemas), and `tenancy/cross-tenant.test.ts` and `tenancy/same-company.test.ts` at run time |

A5 was not one of my 7 Dec decisions: it is the bootcamp's multi-tenancy rule (AGENTS.md, since step 7), and the check now enforces it. I can still ask for it to be dropped from the check.

## Proposed, not decided

Prompt 6 asked about folder import rules, and I haven't decided them yet. The
check does **not** enforce these until I do:

- `widgets/` may import only types (`import type`) from `src/widget-data.ts` (today's code does this).
- `src/` never imports from `test/` or `scripts/` (today's code does this).
- `src/server.ts` never reads `env`; tools get their bindings from `index.ts` (today's code does this).

## What the check cannot catch

A text search sees text, not meaning:

- Code that reaches the driver **indirectly**, for example a helper in an
  allowed file that hands the raw `pg` client out to others.
- A KV key or object name built by `tenantKey`/`tenantObjectName` but from the
  **wrong** ids (say, an id taken from tool input). The cross-tenant suite
  catches that at run time, not this script.
- A secret copied into another variable in `index.ts` and passed somewhere it
  should not go, or logged.
- Dynamic imports, `require()` or imports assembled at run time.
- Input fields with a person or company under another name (`company`, `owner`).
