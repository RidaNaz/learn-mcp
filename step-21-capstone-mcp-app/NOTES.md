https://learn-mcp-step-21.ridanaaz.workers.dev/mcp

Staging: https://learn-mcp-step-21-staging.ridanaaz.workers.dev/mcp

> Production is live. Staging is a second Worker that shares none of production's D1, KV, Hyperdrive or Neon. Design, deploy, evals, how to run, tests and the client table are drafted by Claude as facts. What I built, Choices and why, Sell the work and the Reflection were also drafted by Claude, from Rida's interview, decisions and earlier notes, for her to review (see Who did what). The demo video and project defence are recorded, and their links are below.

# Step 21: Stockroom Inventory (capstone)

## Design

The client interview is done (13 Dec 2026). AbdulRehman played the owner of a small general store. No contact goes in this file.

### Product
Stockroom Inventory is an AI-native inventory and purchasing app for small distributors and retailers. Staff ask Claude or ChatGPT about stock, and the right screen appears in the chat.

### Companies, people and roles
- One Worker, many companies. A company is a Better Auth organization. Sign-in data is in D1 (`learn-mcp-step-21-auth`).
- Roles: **staff** see stock, record movements and say what is low. They do not place purchase orders. **Manager** (the owner) places orders, receives deliveries and changes reorder rules. A second manager (the partner) must approve an order at or above the approval limit. Below that limit the owner's order does not wait.
- The client's words: "Anything over about 50,000 rupees needs my partner's okay." The sample shop uses PKR and an approval limit of 50,000. The owner places the order; the partner is a different person, so the person who raised an order at or above the limit cannot approve it.
- The company, user and role come only from the verified token and are re-checked against D1 on every request. No tool takes a company or a person as input (architecture rule A5).

### Data (Neon, 3NF, forced row-level security, `org_id` on every row)
| Table | Holds | Notes |
| --- | --- | --- |
| `supplier` | name, contact, lead time in days, payment terms | Notes fields are untrusted text |
| `product` | sku (unique per company), name, unit, reorder point, reorder quantity, preferred supplier | |
| `stock_movement` | product, signed quantity, reason (receipt, sale, adjustment, count), who, when | An append-only ledger. The stock level is the sum, so two clerks scanning the same item can never overwrite each other |
| `purchase_order` | supplier, status (draft, submitted, approved, received, cancelled), who created and approved | |
| `purchase_order_line` | order, product, quantity, unit cost | |
| `company_settings`, `audit_log` | kept from step 20 | |
| `company_playbook` | this company's reorder rules (1–6 lines) | Migration `0006`. Managers replace the whole list. Forced row-level security, same as the other business tables |

Stock levels are business records, so they live in Neon, changed inside a transaction. They are never in KV, a Durable Object or Worker memory.

### Core tools
| Tool | Role | Annotations |
| --- | --- | --- |
| `find_products` | staff | read-only |
| `get_stock_levels` | staff | read-only |
| `list_low_stock` | staff | read-only |
| `list_suppliers` | staff | read-only |
| `get_inventory_overview` (KPI screen) | staff | read-only |
| `record_stock_movement` | staff | not read-only, not destructive, idempotent by request key |
| `create_purchase_order` (draft) | manager | not read-only. Staff do not place orders |
| `submit_purchase_order` | manager | not read-only |
| `approve_purchase_order` | a manager who did not raise it, and only when the total is at or above 50,000 PKR. Below that, submitting is enough | not read-only |
| `receive_delivery` | manager | not read-only |
| `get_purchase_order`, `list_purchase_orders` | staff | read-only (the client needs to see an order and what is waiting) |
| `get_company_settings`, `update_company_settings` | staff reads, manager changes | currency and the approval limit |
| `cancel_purchase_order` | manager | `destructiveHint: true`: sealed HMAC confirmation, plus the two-call fallback |

Every list is paginated with a sealed cursor. Errors say what to do next.

### Core screens (widgets)
The model picks one screen from the question. `stock-table` is for seeing stock or finding a product (`find_products`, `get_stock_levels`). `reorder-form` is for deciding a reorder (`list_low_stock`): products grouped by supplier, quantities editable, and the button creates a draft only; further pages load in the form. `purchase-order-card` is one order (`create`, `submit`, `approve`, `receive`, `get`), with the next step as a button; cancelling stays in the chat because it needs a typed confirmation. `kpi-cards` is the headlines (`get_inventory_overview`): counts, stock value, orders waiting. A list of orders stays as text. A host without widgets still gets the same answer in words.

### What the client said
Quoted from the interview. These are AbdulRehman's words.

- Stock today: "a notebook and my memory." The spreadsheet "is never right." If someone asks whether they have 20, "I walk to the shelf and look."
- What runs out: rice, cooking oil, sugar, cold drinks. They notice "when a customer asks and I have to say no."
- Who orders: "My staff can tell me what's low, but I place the orders." Over about 50,000 rupees needs the partner, today over WhatsApp, "and sometimes he doesn't reply for a day, so the order just sits."
- Drafts: "I start writing what I need in the morning... and I finish at night or the next day. Half-done lists get lost." "I'd love to save it as a draft and come back."
- Deliveries: usually 2 to 4 days. Partial deliveries are common: "they bring 8 of 10 cartons and say the rest comes tomorrow." "I've paid for things I never got."
- Weekly check: "Yes, if it's quick." It should say "these 6 items are low, want to order them?" "A long report would just be extra work."
- Price: 1,500 to 3,000 rupees a month if it stops them running out. They would refuse it if setup is complicated, staff cannot use it on a phone, it needs constant typing, or "my data gets locked in and I can't export it."

### Extras we built
Three. Each one is something they described. The price check against Cloudflare and Neon is under Handover.

| Extra | Need, in their words | Why something simpler is not enough | Cost | Fallback |
| --- | --- | --- | --- | --- |
| Durable Object: purchase-order draft | "I'd love to save it as a draft and come back." Half-done lists get lost between morning and night. | A Neon purchase order is the saved order. The half-written list exists before that, across separate messages. KV can drop a change between messages, and Worker memory is gone on the next request. | Durable Objects free tier, one object per user | Pass every line in one `create_purchase_order` call |
| Workflow: approval and the rest of a delivery | The partner "doesn't reply for a day, so the order just sits." Partial deliveries: "the rest comes tomorrow," and they have paid for goods that never arrived. | `approve_purchase_order` and `receive_delivery` already record the decision and what arrived. They do not wait a day or remind anyone that cartons are still owed. A queue cannot wait for a person. | Workflows free tier | The owner checks `get_purchase_order` and records the rest with `receive_delivery` |
| Skill: `weekly-reorder-review` | "these 6 items are low, want to order them?" A long report "would just be extra work." | A tool description is not a procedure, and it cannot hold this shop's own reorder rules. The skill stays short: name the low items and ask. The per-company playbook is served only to that company. | No extra service. The playbook is a private resource. | The same short procedure as a prompt, or `list_low_stock` and the reorder form |

Also, because they would refuse the product otherwise: a read-only export of this company's stock and open orders, so the data is not locked in. That is one tool, not another platform. Staff use it in the Claude or ChatGPT app on a phone. There is no separate phone app. The weekly check stays a short question, not a report.

The draft is a Durable Object (`get_order_draft`, `update_order_draft`, `save_draft_as_order`, `discard_order_draft`): saving it creates the Neon purchase order, and the draft is cleared only after that succeeds. `export_inventory` lists this company's stock and open orders. The follow-up Workflow waits up to a day for a partner's approval or for the rest of a delivery, re-checks in D1 that the starter is still a manager, and writes an audit row only if they still are. `get_company_playbook` and `update_company_playbook` hold the shop's reorder rules, and the shared skill is `weekly-reorder-review`. Migration `0006_company_playbook.sql` is applied on the live databases.

### Extras we did not build
- Resources and starter prompts: the weekly check is the skill above. A prompt would not keep the shop's own rules.
- Company SSO: one shop, signing in with email. They did not ask for a company identity provider.
- Enterprise database: one small shop on the shared tables. Nobody asked for a database of their own. The live Worker still has an enterprise Hyperdrive (`step-21-live`) because the account already had that project; shops in the demo sit on the shared tables.
- Search by meaning: they ask "do we have 20 of these?", which is a name or SKU lookup, not a search over documents.
- A KV cache of the catalog: their complaint is that the spreadsheet is already stale. Stock is read from Neon. Settings can stay cached; that cache is not a product extra.
- Queues: they are not importing a price list or a stock-count file. A bulk import would be the constant typing they would refuse.
- Tasks: a month-end report is the long report they said they would skip.
- Events: they want the weekly question and a reminder while a delivery is unfinished. That wait is the Workflow, not an event feed.
- Self-serve billing: one shop, invoiced. They did not ask to pick a plan and pay by card.
- Directory listing: this is built for this shop, not listed for strangers to find.

### Sample companies for tests and screenshots
Two fictional companies with different stock, so the same question gives different answers. Rida Naz's grocery is company one (Hurriya is staff; Minahil is also a manager there). Company two is Minahil's own shop: hardware (drill, paint, screws), not groceries. Same question, different list: `claude-reorder.png` vs `claude-other-company.png`.

## Deploy

Production deployed 13 Dec 2026: https://learn-mcp-step-21.ridanaaz.workers.dev/mcp (version `5c17d354-384c-4525-a0c4-d56a121c15ab`). Compatibility date `2026-12-13`. TypeScript 7.0.2. No `nodejs_compat`. Worker secrets `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set. `.env.production` was deleted after the live migrations.

Staging deployed 13 Dec 2026: https://learn-mcp-step-21-staging.ridanaaz.workers.dev/mcp (version `f0b82d8a-5f7d-4660-9e18-d943e1907c02`). Its own D1 `learn-mcp-step-21-staging-auth`, KV `learn-mcp-step-21-staging-settings`, Hyperdrive `f92b55c90a1f427b81ca52655310b718` and `a529fe846dcc4aa3a491019096ee03c6`, Workflow name `learn-mcp-step-21-staging-order-follow-up`, rate-limit namespace `2102`, Neon branches `step-21-staging`. Staging secrets are different values from production.

Live checks on both Workers: `POST /mcp` without a token returns 401 with the sign-in challenge; OAuth metadata and `/sign-in` return 200.

| Environment | Worker | Business data | Auth |
| --- | --- | --- | --- |
| production | `learn-mcp-step-21` | shared Neon `step-21` (`ep-old-dream-bi2ozons`) through Hyperdrive `c45f8d9db3114a77aa3cb1a076e1b7ff`; enterprise `step-21-live` (`ep-sweet-sun-bio9hmfo`) through `862dcffdcb744b70a7f18159bea3f5a9`. Caching off. Migrations 0001–0006 | D1 `learn-mcp-step-21-auth` (`6c4451d1-7b91-4932-8169-95dd6b1d969b`) |
| staging | `learn-mcp-step-21-staging` | `step-21-staging` branches, own Hyperdrive | D1 `learn-mcp-step-21-staging-auth` (`f3c8a59e-d23c-4641-b7a3-16ec62d0b33a`) |
| local | `cf dev` | `.env` points at `step-21-dev` | local D1 |

CI is `.github/workflows/step-21-ci.yml`: architecture check, typecheck, tests excluding tenancy, then the cross-tenant suite as its own job step.

## Evaluation

25 prompts in `evals/prompts.json`. Expected first tool, a subset of arguments, and (for the manual pass) which screen should appear.

**Manual pass, 14 Dec 2026:** 25/25 in claude.ai, Claude Desktop and ChatGPT against the live Worker, Rida Naz's grocery company. Recorded in `evals/manual-pass.md`. Widgets seen: `stock-table` (1, 2, 4), `reorder-form` (3, 25), `kpi-cards` (5), `purchase-order-card` (7, 10, 11, 14, 15). Several write prompts have no widget, which is expected.

Notes from that pass: a Neon purchase order in status `draft` and the Durable Object order-list are both called drafts, so prompt 9 offered to edit the Neon draft until it was told to use the unsaved list. Prompts 11–17 asked for PO-00042, which did not exist; the purchase-order card on 11, 14 and 15 is PO-00011 (PKR 10,600), submitted and auto-approved under the limit.

**Automated connector run (`npm run evals`)** is not done. It needs an API key. The connector run does not show widgets; the Widget column is the manual pass.

AbdulRehman also sat five acceptance tests on the live MCP in claude.ai on 14 Dec 2026. All five pass. His words and the caveats he asked to polish first are in `CLIENT.md`.

## Handover

This is the price, the setup, the limits, the shape of the server, and a demo outline for Rida to say in her own words. It is not a live offer to a named business.

### Architecture

```mermaid
flowchart LR
  clients["Claude and ChatGPT"] -->|"Streamable HTTP /mcp"| worker["Worker learn-mcp-step-21"]
  worker --> auth["Better Auth on D1"]
  worker --> tenant["tenant.ts: company, user, role"]
  tenant --> router["router.ts: shared or dedicated"]
  router --> hd["Hyperdrive, cache off"]
  hd --> neon["Neon: supplier, product, stock_movement, purchase_order"]
  worker --> kv["KV settings cache"]
  worker --> draft["UserState Durable Object: order draft"]
  worker --> follow["OrderFollowUp Workflow"]
  follow --> neon
  follow --> auth
```

The company comes only from the verified token. `src/db.ts` is the only place that opens a Neon transaction and sets `app.tenant_id`. Row-level security then keeps each shop on its own rows. A half-written list lives in the Durable Object until it is saved as a purchase order. The Workflow waits; it does not approve or receive.

Boundaries and the A1–A5 checks are in `ARCHITECTURE.md`. `scripts/check-architecture.sh` runs in CI.

### Price

**2,000 PKR a month, invoiced.** No card form in the product. That sits inside the 1,500–3,000 PKR the owner named.

Figures checked 13 Dec 2026. The State Bank of Pakistan's M2M rate on 11 Dec 2026 was 276.26 PKR per US dollar, so 2,000 PKR is about 7.20 dollars. Published platform prices that day:

- [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) is 5 dollars a month minimum, then 10 million requests included. Workers Free is 100,000 requests a day, shared by every Worker on the account. This account already runs the earlier steps, so the invoice assumes the paid minimum rather than zero.
- [Hyperdrive](https://developers.cloudflare.com/workers/platform/pricing/) on the free plan is 100,000 queries a day. Paid is unlimited. One shop's questions do not reach that.
- [Workflows](https://developers.cloudflare.com/workers/platform/pricing/) on the free plan allow 3,000 steps a day. A wait is one run per order, not a report.
- [Neon Free](https://neon.com/docs/introduction/plans) (plans page updated 11 Dec 2026) is 100 CU-hours and 1 GB per project. Launch compute is 0.106 dollars per CU-hour and storage is 0.35 dollars per GB-month, only if the shop outgrows the free allowance. Compute scales to zero after 5 idle minutes.

One shop on the shared tables, with the limits below, stays inside the Workers paid minimum plus the Neon free allowance. A second shop is more rows in the same database, not a second bill, until request volume or storage leaves those allowances. The price is reviewed then. It is not a Stripe plan.

### Setup for a new shop

1. The owner signs in. That creates their company, and they are the manager.
2. A manager sets the currency to PKR and the approval limit to 50000.
3. The owner invites the partner as a manager (Better Auth admin). Staff are invited as members. Staff can report what is low. They cannot place an order.
4. The owner connects the server in the Claude or ChatGPT app, including on a phone. There is no separate app to install.
5. They ask "what is low?" and, if they want, save their reorder rules with `update_company_playbook`.

### Limits

- A half-written list lives for 24 hours, at most 20 lines, and it is not an order until it is saved.
- Under 50,000 PKR, submitting approves. At or above that, a different manager must approve. The follow-up waits one day and writes a reminder. It does not approve or receive on its own.
- The export returns at most 200 stock rows and 100 orders, and says when it was cut off.
- The playbook is at most 6 short lines.
- A long report, a bulk import, and search-by-meaning are not in this product. The weekly check is the short question in the skill.

### Demo, about three minutes

Everything below is in Claude, on the live Worker, with the shop's connector already added.

1. As staff (Hurriya): "What is low and should be reordered?" The reorder screen appears. Asking to create a purchase order is refused, because only managers place orders.
2. As the owner: start an unsaved order list, change it, save it as a purchase order. Then a small order (5 of COLA-1L, about PKR 6,600) is submitted and approved at once, because it is under 50,000 PKR.
3. A large order (100 of COLA-1L, PKR 132,000) is submitted and waits. The owner cannot approve their own order (refused). The second manager approves it.
4. 40 of COLA-1L arrive on that order. Stock goes up by 40, and the order stays open with the rest still owed.
5. Export of stock and open orders. The data is not locked in.

Demo video (up to three minutes): https://youtu.be/Ymmn65S-yjM

## How to run

From `step-21-capstone-mcp-app/`, with a git-ignored `.env` that has `DATABASE_OWNER_URL` and `DATABASE_OWNER_URL_ENTERPRISE` (owner connection strings for the step 21 Neon branches; never commit them):

```bash
npm ci
npm run typecheck
npm run db:migrate
npm run db:app-url
npm test
npm run test:tenancy
```

Local Worker: `npm run dev` (builds widgets and skills first). Connect the Inspector or a client to `/mcp`.

Deploy (only when asked): `npm run deploy` for production, `npm run deploy:staging` for staging. Secrets are set with `cf workers secrets update`, run in the learner's own terminal. Live auth schema: `npm run auth:migrate:remote` (or `:staging`). Seed one company: `npm run db:seed -- <organizationId> [distributor|hardware]`.

Evals: `npm run evals:login` then `npm run evals` (needs an API key; not run yet). Architecture: `bash scripts/check-architecture.sh`.

## Tests

**168 passed, 0 failed, 12 files**, `npx vitest run` alone on 14 Dec 2026, 203.74s, against the `step-21-dev` databases. The same **168/168 in 12 files** on throwaway Neon branches `step-21-fresh` (shared: parent `main`, then migrations 0001–0006; enterprise: parent `step-21-dev`, already on 0001–0006), 362s. Tests seed their own companies. Miniflare logs `instance.already_exists` when a follow-up is started twice with the same id; `startFollowUp` ignores that and the tests still pass.

Fresh-clone on committed HEAD `6f29407`: `npm ci && npm run build:widgets && npm run typecheck` passed.

Live, 14 Dec 2026: production and staging `POST /mcp` 401, OAuth protected-resource 200, `/sign-in` 200.

| File | `it(` count | What it covers |
| --- | --- | --- |
| `inventory.test.ts` | 22 | core tools, annotations, staff cannot place or approve, concurrent movements |
| `tenancy/cross-tenant.test.ts` | 7 | isolation plus a coverage check that fails if a tool is not covered |
| `confirm.test.ts` | 25 | sealed HMAC confirmation; `cancel_purchase_order` and `remove_member` are the `destructiveHint: true` tools |
| `widgets.test.ts` | 6 | four screens and the reorder form keeping ticks across pages |
| `extras.test.ts` | 4 | draft Durable Object, export, follow-up re-check after remove/demote |
| `injection.test.ts` | 3 | untrusted supplier/order notes and a forged confirmation cancel nothing |
| `security.test.ts` | 6 | threat-model tests named in `SECURITY.md` |
| others (`auth`, `company`, `router`, `tenant`, `observability`) | 55 | sign-in, settings, routing, tenant helper, logs |

## Client testing

Rida typed every prompt. Claude did not drive the clients. All shots below are the same shop (Rida Naz's grocery company) unless a later file says otherwise.

| File | Client | User / company | Exact question | What it shows |
| --- | --- | --- | --- | --- |
| `claude.png` | claude.ai | manager, Rida Naz's grocery | "Save that draft as an order and submit it." | `purchase-order-card`: PO-00006 cola 100 cases, PKR 132,000, draft then waiting for approval |
| `claude-reorder.png` | claude.ai | same shop | low-stock / reorder | `reorder-form`: 4 low (rice, oil, cola, large cartons), grouped by Al-Noor, Sunrise, Karachi Packaging |
| `claude-approved.png` | claude.ai | a different manager, same shop | "approve PO-00006" | `purchase-order-card`: PO-00006 approved, awaiting delivery; raiser cannot approve their own |
| `claude-desktop.png` | Claude Desktop | manager, same shop | "How is the shop doing?" | `kpi-cards`: 12 products, 3 low, 0 out of stock, stock value PKR 1,139,020; 2 waiting, 7 on order |
| `claude-refused.png` | claude.ai | Hurriya, staff in Rida Naz's grocery | "Create a purchase order for 40 bags of Basmati rice 5 kg (RICE-5K) from Al-Noor Foods." | Server refused twice: role is staff, only managers place orders |
| `claude-other-company.png` | claude.ai | Minahil, her own company | "what is low?" | `reorder-form`: 3 low, hardware not groceries — cordless drill (DRILL-13), white emulsion paint (PAINT-W4), wood screws (SCREW-50); Faisal Tools, Indus Paints, Bolt & Nut Works |
| `chatgpt.png` | ChatGPT | manager, same shop | "submit the draft PO-00008" | `purchase-order-card`: PO-00008 rice + oil, PKR 608,000, waiting for approval |
| `chatgpt-reorder.png` | ChatGPT | same shop | "what is low in inventory?" | `reorder-form`: same 4 low products |
| `chatgpt-overview.png` | ChatGPT | same shop | "how is the shop doing?" | `kpi-cards` (12 products, 4 low, PKR 1,110,170) with `reorder-form` below |

Screens from intent: Claude has reorder-form, purchase-order-card and kpi-cards (the KPI shot is Desktop). ChatGPT has those three. `stock-table` was used in the 25-prompt eval and is not in a screenshot file. Same "what is low?" in two companies: grocery rice/oil/cola vs hardware drill/paint/screws. Staff refusal is `claude-refused.png`. Screenshot set for phase J is complete.

What the live clients showed, from `CLIENT.md`: AbdulRehman passed all five acceptance tests. He would not refuse at 2,000 PKR/month. Polish they asked for first (not failed tests): draft TTL of several days; "N rice still owed" in words; no raw JSON on follow-up; export with line details. They asked to clean demo rows (PO-00014, PO-00012 oil, duplicate drafts) before a recorded demo.

## Carry-forward

Present in this step's code and tests, unless a gap is named:

- Forced RLS and `app_rw` `NOLOGIN NOBYPASSRLS` (migration 0001). The company is set once per transaction in `src/db.ts` (`set_config(..., true)`). Isolation is Postgres default (`BEGIN` / `BEGIN READ ONLY`), not a named `SET TRANSACTION` in the tenant helper.
- Company from the verified token only; membership and role re-checked on every request; no company or person as tool input (A5).
- Sealed cursors keyed from `BETTER_AUTH_SECRET`.
- Cross-tenant suite as its own CI step that fails if a tool is not covered.
- Sealed HMAC `requestState` plus the two-call fallback on every `destructiveHint: true` tool (`cancel_purchase_order`, `remove_member`).
- Workflow follow-up re-checks current membership and role in D1 before each write; extras tests remove and demote partway through a run.
- Untrusted-text handling for supplier and order notes; audit log; per-company KV keys through `tenantKey`.
- `ARCHITECTURE.md` rules A1–A5 and `scripts/check-architecture.sh` in CI.
- TypeScript 7, `compatibilityDate` 2026-12-13, no `nodejs_compat`, no secrets in git.
- Retrieval question set: not in this product (pgvector was not an extra).
- Evals through the Claude API MCP connector: not run yet (needs an API key). Manual 25/25 is done.

## Known gaps (honest)

- Automated eval not run (needs an API key). Manual 25/25 is done.
- Client polish not built: draft TTL still 24 hours; owed remainder is not a spoken "N still owed"; follow-up text can look like JSON; export has no line details.
- `ARCHITECTURE.md`'s one-picture tree still names leftover sales files; the A1–A5 checks are what CI runs.

## Who did what

Claude built the Worker, tools, screens, extras, tests, threat model, eval set, architecture diagram, price arithmetic, setup steps and the factual parts of this file. Rida ran the client interview, had AbdulRehman sit the live app (five tests pass), filled the 25/25 manual eval in three clients, and took the screenshots. The extras, the 50,000 PKR rule, and staff not placing orders are her decisions from those answers. The sections below were drafted in her earlier NOTES voice from this step's facts, at her ask, for her to review before she tags.

## What I built

Stockroom Inventory for one small general store. Staff ask Claude or ChatGPT what is low; the owner places the orders; the partner approves the large ones. There is no separate app.

- **Core.** Products, suppliers, an append-only stock ledger, and purchase orders in Neon, with this company's people and roles in D1. Four screens in the chat: stock table, reorder form, one order, headlines. Staff can see stock and record a sale. They cannot create, submit or approve an order.
- **Three extras, from what they said.** A Durable Object holds the half-written morning list until it is saved as a real order. A Workflow waits up to a day for the partner, or for the rest of a delivery, and only writes a reminder — it never approves or receives on its own. The `weekly-reorder-review` skill names the low items and asks; the shop's own reorder rules sit in a private playbook.
- **Export.** `export_inventory` is read-only for this company's stock and open orders, because they would refuse the product if the data was locked in.
- **The 50,000 PKR rule.** Under that, submitting approves. At or above it, a different manager must approve. The person who raised the order cannot.

AbdulRehman sat five acceptance tests on the live MCP in claude.ai. All five pass. The polish he asked for first (draft lasting several days, "N still owed" in words, no raw JSON, a richer export) is listed in `CLIENT.md`. It is not built yet.

## Choices and why

- **Only extras they named.** A half-done list, a partner who does not reply for a day, and a short weekly check. I did not add SSO, a dedicated database, search by meaning, a bulk import, Tasks, Events, Stripe or a directory listing, because they did not ask and some of those are the "constant typing" they would refuse.
- **Staff do not place orders.** Their words: "My staff can tell me what's low, but I place the orders." A staff token is refused on create, submit and approve. That is a server check, not a note in the tool description.
- **Two kinds of draft, on purpose.** The Durable Object is the unsaved list across messages. Neon `draft` is the saved purchase order. KV can drop a change between turns, and Worker memory is gone on the next request. The names still confuse the model (eval prompt 9); that is a known gap, not a reason to merge them.
- **The Workflow waits; it does not decide.** `approve_purchase_order` and `receive_delivery` already record the yes and what arrived. What they needed was a wait of up to a day and a reminder that cartons are still owed. A queue cannot wait for a person. Before each write the run re-checks in D1 that the starter is still a manager.
- **A skill, not a report.** They asked for "these 6 items are low, want to order them?" A long report "would just be extra work." The playbook is this shop's rules and is served only to them.
- **2,000 PKR a month, invoiced.** Inside the 1,500–3,000 they named. No card form, because this is one shop, not a directory listing. The running cost is the Workers paid minimum plus Neon free.

## Sell the work

Required reading: [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it.

The first service I would sell is not the MCP server. I would sell a weekly restock, done, for a small grocery shop like AbdulRehman's: name what is low, draft the order, wait for the owner (and the partner if it is at or above 50,000 PKR), and record what arrived, including the remainder. The accepted result is one completed weekly restock — the owner confirmed the list, the order is saved, and any partial delivery still shows what is owed. I would charge **500 PKR per accepted restock**. Four of those in a month is 2,000 PKR, which sits in the 1,500–3,000 they said they would pay if stockouts stop. They still approve the money; I still answer for the setup and for a restock that was recorded wrong.

## Practice

Practice: 1 B, 2 C, 3 A, 4 D, 5 A, 6 B, 7 C, 8 D, 9 D, 10 A, 11 B, 12 A, 13 D, 14 C, 15 B

## Project defence

Here is the Video: https://youtu.be/b5VXNpEOODU

## Reflection

- **What I learned:** the capstone is not "add every extra." Each extra has to come from something the client said, with a cost and a fallback, and staff vs manager has to be a server refusal, not a sentence in the tool description.
- **What was hard and how I got past it:** the evals used fixture SKUs that this grocery shop does not have, and the model mixed the Durable Object list with a Neon draft. I rewrote the prompts for COLA-1L and OIL-5L, told it to use the unsaved list, and AbdulRehman then sat the five tests on the live MCP in claude.ai.
- **What I will learn next on my own:** how to run the evals through the Claude API MCP connector (an API key, then `npm run evals`), and how to make the owed remainder a plain sentence so a manager does not have to compare Qty with Received.
