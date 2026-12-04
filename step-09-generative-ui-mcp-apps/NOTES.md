# Step 09 notes: Generative UI with MCP Apps

**Live MCP URL:** https://learn-mcp-step-09.ridanaz.workers.dev/mcp

## Deploy details

- **Deployed:** 4 Dec 2026 (UTC). Code version `23f1141a-6cbc-46fe-b64c-62810d949e1b`; the live version is `792ac442-eeab-4cf9-9edf-df6c4c49f95e` (the same code, after the new secret).
- **Live migrations:** none needed. The live `step-09` branches were made from `step-08` and are already at 0012 in both projects (checked with `migrate.ts --status`; the temporary `.env.production` was deleted). D1 `learn-mcp-step-09-auth` has both auth migrations.
- **New secret:** a fresh `BETTER_AUTH_SECRET` (32 random bytes, never shown), so tokens from step 08 don't work here.
- **Bindings** (`wrangler deploy` output, matching `wrangler.jsonc`): D1 `learn-mcp-step-09-auth`, KV `SETTINGS_CACHE`, Hyperdrive `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE` (both `app_rw`, caching disabled, pointing at the live step-09 branch hosts), `AI`. Upload 4,922 KiB, 938 KiB gzipped.
- **Live checks:** `POST /mcp` without a token → 401 with `WWW-Authenticate` pointing at the protected-resource metadata; `/.well-known/oauth-protected-resource` (and `/mcp`) → 200; `/.well-known/oauth-authorization-server` → 200 with `client_id_metadata_document_supported: true`; `/sign-in` → 200.

## Setup (copied from step 08 on 4 Dec 2026)

- Code copied from `step-08-semantic-search-pgvector/` with its `package-lock.json`, installed with `npm ci`.
- Renamed to step 09: Worker `learn-mcp-step-09`, `package.json`, server version `9.0.0`, `BETTER_AUTH_URL`, D1 scripts, test client `step-09-test`, script comments. `compatibility_date` is `2026-12-04` (today in UTC), with no `nodejs_compat` flag.
- Its own resources, none shared with step 08:
  - D1 `learn-mcp-step-09-auth`, with both auth migrations, and the users, companies, members and tenant tiers copied from step 08's D1. Sessions, OAuth clients, tokens and signing keys were not copied, because the step has a new `BETTER_AUTH_SECRET`.
  - KV `learn-mcp-step-09-settings`.
  - Neon branches `step-09` (from `step-08`) and `step-09-dev` (from `step-08-dev`) in both the shared project and the enterprise project.
  - Hyperdrive `learn-mcp-step-09` and `learn-mcp-step-09-enterprise`, both as `app_rw` with query caching disabled, pointing at the live step-09 branches. The `app_rw` password was rotated on the new branches only.
- CI: `.github/workflows/step-09-retrieval.yml` runs the typecheck and the retrieval question set for this step.
- Neon branch limit: the free plan allows 10 branches per project, so `step-05-dev` and `step-06-dev` were deleted from the shared project. The live `step-05` and `step-06` branches that graders use are untouched.

## Carry-forward check

| Feature from earlier steps | Still here? | Proof |
| --- | --- | --- |
| Forced row-level security, `app_rw` without `BYPASSRLS` | Yes | migrations 0009 to 0011; `test/checks.test.ts`, `test/isolation.test.ts` |
| Sealed cursors, key derived (HKDF) from `BETTER_AUTH_SECRET` | Yes | `src/cursor.ts`; no key constant in code |
| Cross-tenant suite | Yes | `test/tenancy/` passes (part of the 53 targeted tests on 4 Dec) |
| Retrieval question set in CI | Yes | `npm run eval:retrieval -- --test --check`: no drop against the baseline (9 found, 2 of 2 abstentions) |
| Server-side confirmation for every `destructiveHint: true` tool | **Restored in step 09** (it was missing in steps 07 and 08) | `src/confirm.ts`: form elicitation plus the two-call fallback, used by `remove_member` and by `add_policy_document` when it replaces a document; `test/confirm.test.ts` (9 tests). The only two `destructiveHint: true` tools are these two |

## Measured numbers

- **Widget page size:** 883 KB per page, **218 KB gzipped**. The script is shared, so React and the SDK are in the Worker once. Most of it is Zod and the MCP client that the ext-apps SDK uses to check every message (444 KB and 159 KB before minifying), then React DOM (205 KB).
- **Worker upload:** 4,922 KiB, **938 KiB gzipped** (`wrangler deploy --dry-run`), under the free plan's 3 MB limit.
- **Order form payload:** at most 200 customers and 200 products, alphabetical; the form says so if the list was cut.

## Problems hit

- **Three separate widget bundles were too big:** 220 KB gzipped each, with React and Zod in the Worker three times. I changed to one shared bundle.
- **The fresh-clone check failed:** `wrangler types` learns about `BETTER_AUTH_SECRET` only from the git-ignored `.dev.vars`, so a clean checkout didn't type-check. `src/secrets.d.ts` now declares the secret's type. Step 08 has the same gap.
- `npm run db:status` failed on the dev branches: `0012_vector_indexes.sql` was edited in step 08 after it had been applied to `step-08-dev`, so the stored checksum was stale. The live branches were fine (their checksum matches the committed file). I checked that both HNSW indexes exist on `step-09-dev` in both projects, then updated the stored checksum there. `step-08-dev` still has the stale checksum.

## What changed in step 09 (facts, for my own write-up)

- **Three React widgets**, as MCP Apps `ui://` pages, built with `@modelcontextprotocol/ext-apps` 2.0.4 (standard APIs only, no `window.openai`):
  - **Orders table** (`ui://stockroom/orders-table.html`) on `list_orders`. "Show more" calls `list_orders` back with the same filters and the sealed cursor; clicking an order calls `get_order` and shows its lines.
  - **Sales chart** (`ui://stockroom/sales-chart.html`) on `get_sales_summary`: bars by month, or ranked bars by product or customer, in plain SVG, with the numbers in a table under it.
  - **Order form** (`ui://stockroom/order-form.html`) on a new read-only tool `open_order_form`, which sends the company's customers and products. The form calls `create_order` through the host, then tells the model with `updateModelContext`.
- **Linking:** each tool names its page in `_meta.ui.resourceUri` (and the older `ui/resourceUri` key). Every widget tool still returns a text summary, so a client without widgets still gets an answer.
- **One bundle:** esbuild bundles all three widgets with React and the SDK into one script (`npm run build:widgets`); each page is that script plus the name of its widget. Nothing is loaded from outside, and the pages declare no outside domain.
- **Shared schemas:** `src/widget-data.ts` holds the Zod schemas of the results the widgets draw. The server uses them as output schemas, and the widgets import only their types.
- **Server-side confirmation is back** for `remove_member` and for replacing a policy document (`src/confirm.ts`).
- **A local test host** (`widgets/test-host`): every widget in a sandboxed iframe, fed sample results through the standard `AppBridge`, with light and dark themes and a log of every call the widgets make.

## What I built

I gave the Stockroom server screens. Three tools now show a React widget in the chat instead of only a text table:

- `list_orders` shows an **orders table**. The user can open an order to see its lines and load the next page, and the widget asks the server for these itself.
- `get_sales_summary` shows a **sales chart**: bars by month, or ranked bars by product or customer.
- A new read-only tool, `open_order_form`, shows an **order form** with the company's own customers and products. The form records the order by calling `create_order`.

The model picks the screen from what the user asks, because each tool's description says which screen it shows and when to use it. Every widget tool still answers in text, so it works in an app that shows no widgets.

I also brought back the server-side confirmation from step 2, which steps 7 and 8 had lost. `remove_member`, and `add_policy_document` when it replaces a document, now change nothing until the user says yes.

## Choices and why

- **Standard MCP Apps only.** I used `@modelcontextprotocol/ext-apps` and nothing ChatGPT-only or Claude-only, so one widget works in both. The screenshots show it does.
- **Fixed screens the model chooses** (book lesson 20.10), not HTML the model writes, because fixed screens are the ones I can keep safe. React shows every name as text, and a test with HTML in a customer name confirmed it.
- **A text answer behind every screen** (lesson 20.9), so ChatGPT, Claude and any app without widgets all get a useful reply.
- **One shared bundle.** Three separate bundles put React and Zod in the Worker three times. One script with a `data-widget` name per page keeps the Worker at 938 KiB gzipped.
- **No data in the pages.** The `ui://` pages are the same for every company. Data arrives only in the tool result, and the widget's own calls go back through the host with the user's token, so the server checks the company on every call. That is the tenant-isolation answer for widgets.
- **The form calls `create_order`; it never saves by itself.** The server prices every line again, so the form's estimate is only a guide. The button locks while saving and after success, because `create_order` isn't idempotent.
- **A new `open_order_form` tool** instead of a widget on `create_order`. Opening a form is read-only, and creating an order stays a separate, deliberate write.
- **Confirmation checked by the server, not the description.** A sentence asking the model to confirm can be skipped. Now the server asks with a form when the app supports one, and otherwise needs a second call with `confirm: true`. An impossible removal is refused before any question is asked.
- **One Zod schema per widget result** (`src/widget-data.ts`). The server checks results with it and the widgets use its types, so a changed field breaks the widget's type-check, not the screen.

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both step-09-dev branches and the
# Workers AI account id and token (see .env.example); .dev.vars from .dev.vars.example
npm run db:migrate          # every tenant database (nothing new in step 09)
npm run db:app-url          # app_rw passwords, local Hyperdrive URLs into .env
npm run auth:migrate:local
npm run build:widgets       # the React widgets into dist/ (dev, test, typecheck and deploy run it first)
npm run typecheck           # server, tests, scripts and widgets (tsc -p widgets)
npm test                    # both dev databases; the test embedder, no network
npm run eval:retrieval -- --test --check   # what CI runs
npm run dev
```

To look at the widgets without a chat app: run `npm run build:widgets`, then `python -m http.server 4173 -d dist/widgets` and open http://localhost:4173/test-host.html.

## Tests

**324 tests, 324 passing**, run on their own against the shared and dedicated `step-09-dev` branches (4 Dec 2026, 296 s). Step 08 had 299. The retrieval check `eval:retrieval --test --check` passes. The fresh-clone check passes (`npm ci`, then `npm run typecheck`, which builds the widgets first).

New or changed in this step:

| File | What it proves |
| --- | --- |
| `widgets.test.ts` (16) | The three widget tools name their `ui://` page and no other tool does; the pages are listed and served with the MCP Apps mime type and no outside domain; they are self-contained and the same for every company; each widget tool still answers in text; `open_order_form` offers the company's own customers and products, gives an empty company a clear sentence and takes no input; what the form sends, `create_order` accepts, at the price the form estimated; the chart and estimate helpers. |
| `confirm.test.ts` (9) | `remove_member` and replacing a policy document change nothing until the user confirms: the two-call fallback, the form accepted, the form declined (even with `confirm: true` from the model), the box unticked; an impossible removal is refused before any form is shown; a new document needs no confirmation. |
| `tenancy/cross-tenant.test.ts` | **Tenant isolation:** `open_order_form` joins the every-tool sweep (nothing of the other company in its answer); removing the other company's admin fails even with `confirm: true`; a `ui://` URI with another company's id is refused. |
| `server.test.ts`, `company.test.ts`, `documents.test.ts` | Updated for the new tool, the widget resources and the confirmation step. |

## Client testing

Tested on 4 Dec 2026 against the live server, in **claude.ai** (Sonnet 5.5) and **ChatGPT** (free plan, custom MCP server), signed in as Rida (Rida Naz's company, shared tier). I checked every figure below against the live `step-09` branch.

| Screenshot | Client | User and company | Question | What it shows |
| --- | --- | --- | --- | --- |
| `claude.png` | claude.ai | Rida, Rida Naz's company | "Show me our orders from December 2026." | The **OrdersTable widget** rendering in the chat: 2 of 2 orders, SO-1219 and SO-1218, City Mart, Islamabad, 7 units, PKR 6,075 each (matches the database). Claude also noticed the two orders are identical: they were recorded twice while testing `create_order` in step 08. |
| `claude-2.png` | claude.ai | Rida, Rida Naz's company | "Show me our orders from November 2026." | The same widget with 21 of 21 November orders, newest first (SO-1217 Green Valley Grocers, Peshawar, PKR 27,970 at the top; all match). Claude asked for 25 per page, so everything fit and there was no "Show more". |
| `chatgpt.png` | ChatGPT | Rida, Rida Naz's company | "Chart our sales by month for the last 12 months." | The **SalesChart widget** rendering in ChatGPT: 2025-12-01 to 2026-11-30, 217 orders, PKR 5,904,115 (matches), March 2026 the highest month. |
| `chatgpt-2.png` | ChatGPT | Rida, Rida Naz's company | (same answer, scrolled) | Under our widget, ChatGPT also drew its **own** chart from the tool's data, with the same totals. |
| `chatgpt-3.png` | ChatGPT | Rida, Rida Naz's company | "Remove Hurriya from my company." then "yes" | The **server-side confirmation**: the first call removed nobody and returned `needsConfirmation` (ChatGPT showed no form, so this is the two-call fallback); only after "yes" did the second call, with `confirm: true`, remove her. Emails pixelated. |

### What I learned from the clients

- Both clients rendered the same `ui://` pages with no client-specific code, and both followed the dark theme.
- Claude asked me to pick the connector before its first call. ChatGPT rendered our chart and then added a chart of its own from the same data, so a widget doesn't stop the model from also answering in its own way.
- ChatGPT used the two-call fallback for the confirmation, not a form.
- The confirmation test really removed Hurriya from Rida's company on the step 09 server (only there: each step has its own auth database). I invited her back with `invite_member` and she accepted the link, so she is a member again (checked in D1).

## Reflection

- **What I learned:** A widget is only a page that the tool result feeds, so the same `ui://` page works in Claude and ChatGPT as long as I use the standard MCP Apps API. The model still decides when to show it.
- **What was hard and how I got past it:** Each page was about 220 KB gzipped, because of Zod, the MCP client and React DOM. Building one shared bundle for all three widgets kept them in the Worker once, and a size budget in the build now stops it from growing unnoticed.
- **What I will learn next on my own:** How to make widget bundles smaller, and how to make the widgets accessible to keyboard and screen-reader users.
