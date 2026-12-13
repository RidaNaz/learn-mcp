https://learn-mcp-step-21.ridanaaz.workers.dev/mcp

> Not deployed yet. This file is a work in progress: the design below is drafted by Claude as facts for Rida to approve, and her own sections are marked **(Rida)** and still empty.

# Step 21: Stockroom Inventory (capstone)

## Design (draft, before the client interview)

Decisions marked ⏳ wait for the client interview.

### Product
Stockroom Inventory is an AI-native inventory and purchasing app for small distributors and retailers. Staff ask Claude or ChatGPT about stock, and the right screen appears in the chat.

### Companies, people and roles
- One Worker, many companies. A company is a Better Auth organization. Sign-in data is in D1 (`learn-mcp-step-21-auth`).
- Roles: **staff** (see stock, record stock movements, draft purchase orders) and **manager** (also approve and cancel purchase orders, change reorder rules).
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
| `create_purchase_order` (draft) | staff | not read-only |
| `submit_purchase_order` | staff | not read-only |
| `approve_purchase_order` | manager, or staff for their own order below the company's approval limit | not read-only |
| `receive_delivery` | staff | not read-only |
| `get_purchase_order`, `list_purchase_orders` | staff | read-only (added in phase D: the client needs to see an order and what is waiting) |
| `get_company_settings`, `update_company_settings` | staff reads, manager changes | currency and the approval limit |
| `cancel_purchase_order` | manager | `destructiveHint: true`: sealed HMAC confirmation, plus the two-call fallback |

Every list is paginated with a sealed cursor. Errors say what to do next.

### Core screens (widgets)
The model picks one screen from the question. `stock-table` is for seeing stock or finding a product (`find_products`, `get_stock_levels`). `reorder-form` is for deciding a reorder (`list_low_stock`): products grouped by supplier, quantities editable, and the button creates a draft only; further pages load in the form. `purchase-order-card` is one order (`create`, `submit`, `approve`, `receive`, `get`), with the next step as a button; cancelling stays in the chat because it needs a typed confirmation. `kpi-cards` is the headlines (`get_inventory_overview`): counts, stock value, orders waiting. A list of orders stays as text. A host without widgets still gets the same answer in words.

### Extras ⏳
Candidates, to be confirmed or dropped after the interview: purchase-order draft in a Durable Object; approval and delivery wait in a Workflow; the `weekly-reorder-review` skill with a per-company playbook. Every extra gets its need, why something simpler is not enough, its cost and a fallback. Every extra left out gets one line.

### Sample companies for tests and screenshots
Two fictional companies with different stock, suppliers and users (one manager and one staff each), so the same question gives different answers. Their data is made up.

### Carry-forward from earlier steps
Forced RLS with the `NOLOGIN NOBYPASSRLS` `app_rw` role, the company set once per transaction in `src/db.ts`, sealed cursors keyed from `BETTER_AUTH_SECRET`, the cross-tenant suite as its own CI step that fails on an uncovered tool, sealed confirmations for destructive tools, the architecture check (rules A1 to A5), audit log, untrusted-text handling, TypeScript 7, today's UTC compatibility date, no `nodejs_compat`.

## Who did what
⏳ Filled in at the end.

## What I built **(Rida)**

## Choices and why **(Rida)**

## Reflection **(Rida)**
