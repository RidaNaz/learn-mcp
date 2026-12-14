https://learn-mcp-step-21.ridanaaz.workers.dev/mcp

Staging: https://learn-mcp-step-21-staging.ridanaaz.workers.dev/mcp

> Production is live. Staging is a second Worker that shares none of production's D1, KV, Hyperdrive or Neon. The design below is drafted by Claude as facts for Rida to approve, and her own sections are marked **(Rida)** and still empty.

# Step 21: Stockroom Inventory (capstone)

## Design

The client interview is done (13 Dec 2026). Client A is a classmate playing the owner of a small general store. No name and no contact go in this file.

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
| `get_purchase_order`, `list_purchase_orders` | staff | read-only (added in phase D: the client needs to see an order and what is waiting) |
| `get_company_settings`, `update_company_settings` | staff reads, manager changes | currency and the approval limit |
| `cancel_purchase_order` | manager | `destructiveHint: true`: sealed HMAC confirmation, plus the two-call fallback |

Every list is paginated with a sealed cursor. Errors say what to do next.

### Core screens (widgets)
The model picks one screen from the question. `stock-table` is for seeing stock or finding a product (`find_products`, `get_stock_levels`). `reorder-form` is for deciding a reorder (`list_low_stock`): products grouped by supplier, quantities editable, and the button creates a draft only; further pages load in the form. `purchase-order-card` is one order (`create`, `submit`, `approve`, `receive`, `get`), with the next step as a button; cancelling stays in the chat because it needs a typed confirmation. `kpi-cards` is the headlines (`get_inventory_overview`): counts, stock value, orders waiting. A list of orders stays as text. A host without widgets still gets the same answer in words.

### What the client said
Quoted from the interview. These are the classmate's words.

- Stock today: "a notebook and my memory." The spreadsheet "is never right." If someone asks whether they have 20, "I walk to the shelf and look."
- What runs out: rice, cooking oil, sugar, cold drinks. They notice "when a customer asks and I have to say no."
- Who orders: "My staff can tell me what's low, but I place the orders." Over about 50,000 rupees needs the partner, today over WhatsApp, "and sometimes he doesn't reply for a day, so the order just sits."
- Drafts: "I start writing what I need in the morning... and I finish at night or the next day. Half-done lists get lost." "I'd love to save it as a draft and come back."
- Deliveries: usually 2 to 4 days. Partial deliveries are common: "they bring 8 of 10 cartons and say the rest comes tomorrow." "I've paid for things I never got."
- Weekly check: "Yes, if it's quick." It should say "these 6 items are low, want to order them?" "A long report would just be extra work."
- Price: 1,500 to 3,000 rupees a month if it stops them running out. They would refuse it if setup is complicated, staff cannot use it on a phone, it needs constant typing, or "my data gets locked in and I can't export it."

### Extras we will build
Three. Each one is something they described. The price check against Cloudflare and Neon comes later; the figures below are the running cost of the extra itself.

| Extra | Need, in their words | Why something simpler is not enough | Cost | Fallback |
| --- | --- | --- | --- | --- |
| Durable Object: purchase-order draft | "I'd love to save it as a draft and come back." Half-done lists get lost between morning and night. | A Neon purchase order is the saved order. The half-written list exists before that, across separate messages. KV can drop a change between messages, and Worker memory is gone on the next request. | Durable Objects free tier, one object per user | Pass every line in one `create_purchase_order` call |
| Workflow: approval and the rest of a delivery | The partner "doesn't reply for a day, so the order just sits." Partial deliveries: "the rest comes tomorrow," and they have paid for goods that never arrived. | `approve_purchase_order` and `receive_delivery` already record the decision and what arrived. They do not wait a day or remind anyone that cartons are still owed. A queue cannot wait for a person. | Workflows free tier | The owner checks `get_purchase_order` and records the rest with `receive_delivery` |
| Skill: `weekly-reorder-review` | "these 6 items are low, want to order them?" A long report "would just be extra work." | A tool description is not a procedure, and it cannot hold this shop's own reorder rules. The skill stays short: name the low items and ask. The per-company playbook is served only to that company. | No extra service. The playbook is a private resource. | The same short procedure as a prompt, or `list_low_stock` and the reorder form |

Also, because they would refuse the product otherwise: a read-only export of this company's stock and open orders, so the data is not locked in. That is one tool, not another platform. Staff use it in the Claude or ChatGPT app on a phone. There is no separate phone app. The weekly check stays a short question, not a report.

Phase F is in the working tree (not committed, not deployed). The draft is a Durable Object (`get_order_draft`, `update_order_draft`, `save_draft_as_order`, `discard_order_draft`): saving it creates the Neon purchase order, and the draft is cleared only after that succeeds. `export_inventory` lists this company's stock and open orders. The follow-up Workflow waits up to a day for a partner's approval or for the rest of a delivery, re-checks in D1 that the starter is still a manager, and writes an audit row only if they still are. `get_company_playbook` and `update_company_playbook` hold the shop's reorder rules, and the shared skill is `weekly-reorder-review`. Migration `0006_company_playbook.sql` is applied on both dev databases.

Phase G so far (not committed, not deployed): `SECURITY.md` names seven risks and the test for each. An order note and a supplier's payment terms that say to cancel every order and remove everyone are returned as data, and a forged confirmation cancels nothing (`test/injection.test.ts`). `OBSERVABILITY.md` and `RELEASE.md` are written. The eval set is 25 prompts in `evals/prompts.json`. `evals/manual-pass.md` is filled: 25/25 in claude.ai, Claude Desktop and ChatGPT (14 Dec 2026). Deployed 13 Dec 2026 at https://learn-mcp-step-21.ridanaaz.workers.dev/mcp. An anonymous call gets 401 with the sign-in challenge, and the OAuth metadata returns 200. `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set on the Worker. The automated eval is not run yet: it needs an API key. Staging is its own Worker at https://learn-mcp-step-21-staging.ridanaaz.workers.dev/mcp, with its own D1, KV, Hyperdrive and `step-21-staging` Neon branches. Staging `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set (different values from production). The production Hyperdrive configs are step 21's own: shared `c45f8d9db3114a77aa3cb1a076e1b7ff` on branch `step-21` (migrations 0001–0006, no shop rows yet), and enterprise `862dcffdcb744b70a7f18159bea3f5a9` on branch `step-21-live`. Schema-only was refused because the project has an old `stripe_billing_lookup` role, so `step-21-live` is a copy of `step-21-dev`, including its test rows. The enterprise branch named `step-21` is still the step 20 sales database and was not migrated.

### Extras we will not build
- Resources and starter prompts: the weekly check is the skill above. A prompt would not keep the shop's own rules.
- Company SSO: one shop, signing in with email. They did not ask for a company identity provider.
- Enterprise database: one small shop on the shared tables. Nobody asked for a database of their own.
- Search by meaning: they ask "do we have 20 of these?", which is a name or SKU lookup, not a search over documents.
- A KV cache of the catalog: their complaint is that the spreadsheet is already stale. Stock is read from Neon. Settings can stay cached; that cache is not a product extra.
- Queues: they are not importing a price list or a stock-count file. A bulk import would be the constant typing they would refuse.
- Tasks: a month-end report is the long report they said they would skip.
- Events: they want the weekly question and a reminder while a delivery is unfinished. That wait is the Workflow, not an event feed.
- Self-serve billing: one shop, invoiced. They did not ask to pick a plan and pay by card.
- Directory listing: this is built for this shop, not listed for strangers to find.

### Sample companies for tests and screenshots
Two fictional companies with different stock, suppliers and users (one manager and one staff each), so the same question gives different answers. Their data is made up.

### Carry-forward from earlier steps
Forced RLS with the `NOLOGIN NOBYPASSRLS` `app_rw` role, the company set once per transaction in `src/db.ts`, sealed cursors keyed from `BETTER_AUTH_SECRET`, the cross-tenant suite as its own CI step that fails on an uncovered tool, sealed confirmations for destructive tools, the architecture check (rules A1 to A5), audit log, untrusted-text handling, TypeScript 7, today's UTC compatibility date, no `nodejs_compat`.

## Handover

Not a live offer yet. The Worker is deployed and both secrets are set. This is the price, the setup, the limits, the shape of the server, and a demo outline for Rida to say in her own words.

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

1. As staff: "what is low?" The reorder screen appears. Point out that staff cannot place the order.
2. As the owner: leave a draft, come back, save it. Submit a small order and show that it is approved because it is under 50,000 PKR.
3. Submit a large order. Show that the owner cannot approve their own, and that the partner can.
4. Record a partial delivery. Show the stock change and that the rest is still owed.
5. Export the stock. Say the data is not locked in.

## Who did what
Rida ran the interview and brought Client A's answers. The three extras, the 50,000 PKR approval rule, and the decision that staff do not place orders come from those answers. The manual eval pass, the screenshots and the defence are hers, and they are not done.

## What I built **(Rida)**

## Choices and why **(Rida)**

## Reflection **(Rida)**
