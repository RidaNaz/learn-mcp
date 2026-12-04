# Step 05 notes: Relational databases and normal forms with Neon

**Live MCP URL:** `https://learn-mcp-step-05.ridanaz.workers.dev/mcp`

Deployed 3 Dec 2026 (version `80777620`; redeployed as `ad0b0ff9` with the compare_designs date fix, problem 5 below). Before the deploy, all 7 migrations ran cleanly on the fresh live Neon branch `step-05`. The secrets (`BETTER_AUTH_SECRET`, and `DATABASE_URL` as the read-only `app_reader`) were uploaded with the deploy (`--secrets-file`), so the Worker never ran without them. Live checks:
- `/mcp` without a token → 401 with `WWW-Authenticate`
- metadata, JWKS and pages → 200
- CIMD is advertised

The step 04 server, now backed by a real business database. Sales data lives in **Neon Postgres**, designed from a messy spreadsheet through **1NF, 2NF and 3NF**. Sign-in stays in **D1** (a new auth database for this step, `auth-step-05`). Three read-only tools let Claude and ChatGPT explain the design, answer business questions and show why normalization matters.

## What I built

| Piece | What it is |
| --- | --- |
| Neon project `learn-mcp` (AWS Singapore, Postgres 18) | Branches: `main` (empty), **`step-05`** (live, used by the deployed Worker) and **`step-05-dev`** (a child of `step-05`, used for experiments and tests) |
| `db/migrations/0001…0007` | Numbered SQL files: the flat spreadsheet, its data, then 1NF, 2NF and 3NF, a seeding function and a read-only role |
| `scripts/migrate.ts` | The migration runner: runs each file once, in order, inside a transaction, recorded in `schema_migrations` with a SHA-256 checksum |
| `app_reader` role | The **only** database user the Worker has. It can `SELECT` the sales tables and nothing else |
| `describe_schema` | Tables, columns, keys and constraints, read from the live Postgres catalog, plus my company's row count per table |
| `answer_business_question` | One of **ten named questions**, each a fixed, parameterized query scoped to the signed-in company |
| `compare_designs` | Runs the same check on the flat spreadsheet and on the 3NF tables, and explains the anomaly |
| `list_company_members` | Carried over from step 04 (admin-only, role re-checked in D1 on every call) |
| Resource `stockroom://schema`, prompt `sales_review` | The step 03 primitives, now about sales instead of notes |

### How a request is answered

```text
Claude / ChatGPT ──Bearer token──▶ /mcp (Worker)
   1. requireMcpAuth: signature, issuer, audience, expiry           (step 04)
   2. resolveTenant: is this user still in the token's company? D1  (step 04)
   3. tool runs FIXED SQL with org_id = $1 (from the token, never from input)
   4. Neon over HTTPS, as app_reader (read-only)
```

## The 1NF → 2NF → 3NF walkthrough

### The starting point: a flat spreadsheet (`staging.flat_sales`, migrations 0001–0002)

A year of sales for a demo distributor (Dec 2025 to Nov 2026): **217 orders in 524 rows**, one row per order line. Every row repeats the customer's name, email and city and the product's name, category and price. The data comes from `scripts/generate-flat-sales.ts` with a fixed seed, so it's the same every time. It includes the mess real spreadsheets have:

| Mess on purpose | Where |
| --- | --- |
| A customer moved, and only the new rows say so | Al-Noor General Store: **32 rows say Karachi** (Dec–Jun), **33 say Hyderabad** (Jul–Nov) |
| A name typed two ways | Madina Cash & Carry (57 rows) vs Madina Cash **and** Carry (23 rows), same email |
| A whole order in one cell | **6 rows**, e.g. `Chocolate biscuits (12-pack); Sugar 1kg; Cooking oil 5L` with prices `480; 155; 2780` |
| Catalog prices changed on 1 July | Black tea 950g sold 26 times at 1450 and 9 times at 1550 |
| A customer who ordered once | Gulshan Mart: one row, order SO-1067 (40 × Sugar 1kg) |

**The three anomalies, shown with queries on the flat table:**

```sql
-- UPDATE anomaly: one customer, two cities (the city is copied onto every row)
SELECT customer_email, array_agg(DISTINCT customer_city) AS cities
  FROM staging.flat_sales GROUP BY customer_email
HAVING count(DISTINCT customer_city) > 1;
-- → orders@al-noor.example | {Hyderabad, Karachi}

-- INSERT anomaly: a new product with no sales yet has nowhere to go.
-- Every row needs an order_ref, a date and a customer. To list "Green tea (25 bags)"
-- you would have to invent a fake order line.

-- DELETE anomaly: delete Gulshan Mart's only order and the customer is gone too.
SELECT customer_name, count(DISTINCT order_ref) FROM staging.flat_sales
 GROUP BY customer_name HAVING count(DISTINCT order_ref) = 1;
-- → Gulshan Mart | 1   (deleting SO-1067 deletes everything we know about them)
```

The flat table also **adds up wrong**. Summing price × quantity skips the 6 multi-product rows, because `'480; 155; 2780'` isn't a number. That gives **PKR 5,786,085** instead of the real **PKR 5,904,115**, so **PKR 118,030 of sales go missing**.

### First normal form (migration 0003, `staging.sales_1nf`)

- **Rule:** each cell holds one value, and there are no repeating groups.
- **What breaks it:** `product`, `category`, `unit_price` and `quantity` in those 6 rows hold lists.
- **Fix:** split each list cell into one row per product, with `numeric` and `integer` types. `unnest()` walks the four lists side by side, so the 2nd product lines up with the 2nd price.
- **Result:** 524 rows become **534**. The key is `(org_id, order_ref, product)`. Revenue now adds up to PKR 5,904,115.

### Second normal form (migration 0004, `orders_2nf`, `products_2nf`, `order_lines_2nf`)

- **Rule:** every non-key column depends on the *whole* composite key.
- **What breaks it** (key `(org_id, order_ref, product)`):
  - `order_date` and the customer columns depend on `order_ref` alone, so they're order facts repeated on every line.
  - `category` depends on `product` alone.
- **Fix:** one table per subject:
  - orders, keyed by `order_ref`
  - products, keyed by `product`
  - order lines, keyed by order + product, keeping only `quantity` and `unit_price`
- **Safety:** the `DISTINCT` insert would fail loudly if two lines of one order disagreed, because the primary key would reject the duplicate.

### Third normal form (migration 0005, the real `public` schema)

- **Rule:** no non-key column depends on another non-key column.
- **What breaks it:** in `orders_2nf`, `customer_name` and `customer_city` depend on `customer_email`, not on the order. That's a transitive dependency (order → email → city), and it's exactly why Al-Noor had two cities.
- **Fix:**
  - A `customers` table, one row per customer, which orders point to by `customer_id`. Each customer's current name and city come from their **most recent** order, so Al-Noor is Hyderabad and Madina is "Madina Cash & Carry".
  - A `categories` table, so a category is one row: renaming it is one `UPDATE`, and a typo can't create a new category.
- **Insert anomaly, fixed:** migration 0005 adds **Green tea (25 bags)** with no sales, which the flat design could not hold.

**The copy we keep on purpose:**
- `order_items.unit_price` repeats a price, which 3NF would normally forbid. It's the price **at the time of sale**.
- Catalog prices changed on 1 July. Black tea's `products.list_price` is now 1550, but the 26 earlier lines keep 1450, so past revenue never changes when the catalog does.
- The column has a `COMMENT` saying so, which `describe_schema` shows to the model.

### Multi-tenant keys (book lesson 19.7)

- Every table has `org_id` (the Better Auth company ID), and every **primary key starts with `org_id`**.
- Every **foreign key includes `org_id`**. So Postgres itself refuses an order of company A that points at a customer of company B; a test proves it.
- `UNIQUE (org_id, email)` lets two companies have the same customer email while one company can't have it twice.

### Constraints that enforce the rules

- `NOT NULL` on every column.
- `CHECK` constraints: quantity 1–100000, prices ≥ 0, an email pattern, non-blank names, order refs like `SO-1234`.
- `UNIQUE` constraints: customer email, product name, category name and order ref per company, and a product once per order.
- `ON DELETE CASCADE` only from an order to its own lines.
- Totals are **computed, never stored**, so they can't drift.

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "has lines"
    products ||--o{ order_items : "sold as"
    categories {
        text org_id PK
        bigint category_id PK
        text name "unique per company"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "unique per company"
        text city
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "unique per company"
        numeric list_price "today's price"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_ref "unique per company"
        bigint customer_id FK
        date ordered_at
    }
    order_items {
        text org_id PK
        bigint order_id PK
        smallint line_no PK
        bigint product_id FK
        integer quantity
        numeric unit_price "price at time of sale"
    }
```

**Final counts for the demo company:**

| Table | Rows |
| --- | --- |
| categories | 5 |
| customers | 12 |
| products | 17 (16 sold, plus Green tea) |
| orders | 217 |
| order_items | 534 |

## The ten business questions

All ten take an optional `from` and `to` date (both included; by default the last 12 full months) and a `limit` (1–50). The SQL is fixed in `src/sales.ts`.

| Question | What it answers |
| --- | --- |
| `monthly_revenue` | Revenue and orders per month |
| `top_products` | Products by revenue, with units |
| `best_customers` | Customers by revenue, with city and order count |
| `revenue_by_category` | Revenue, units and share per category |
| `revenue_by_city` | Revenue and customers per city |
| `average_order_value` | Orders, revenue, average and largest order |
| `slow_movers` | Fewest units sold, including products that never sold (LEFT JOIN) |
| `inactive_customers` | Customers with no order in the period, with their last order |
| `price_changes` | Products sold at a price other than today's list price |
| `repeat_customers` | Customers with 2+ orders, first and last order |

Example answers from the demo data:
- **Top products (whole year):** Cooking oil 5L (PKR 951,100), Basmati rice 5kg (865,710), Instant coffee 200g (773,010).
- **Best customers in November 2026:** Al-Noor General Store (168,190), City Mart (157,645), Sea Breeze Mart (72,680).

## Choices and why

| Choice | Why |
| --- | --- |
| **`@neondatabase/serverless` 1.2.1, HTTP mode (`neon()`)** in the Worker | Every tool is one query, or one read-only transaction of a few queries. HTTP needs no connection to open or keep, which suits a stateless Worker. Hyperdrive and a pooled TCP driver come in step 6, with writes and row-level security. |
| **The same driver's WebSocket `Pool`** in the scripts | Migration files hold many statements and need a real transaction. |
| **A tiny runner of my own** instead of a framework | About 60 lines a learner can read: ordered, run once, transactional, checksummed, locked. No new dependency. |
| **A read-only `app_reader` role** | Least privilege: no tool writes in this step, so the Worker's database user can't either. Its password is set by a script and never committed (the role is created `NOLOGIN` in migration 0007). The owner URL lives only in git-ignored `.env` / `.env.production`, for scripts. |
| **Read-only transactions** (`sql.transaction([...], { readOnly: true })`) | `describe_schema` and `compare_designs` read several things in one round trip, from one consistent snapshot. |
| **`describe_schema` reads `pg_catalog`** | It can never drift from the migrations, and it shows the `COMMENT`s I wrote for the model. |
| **The demo data copied per company** (`copy_demo_company`) | Each Better Auth company has a random ID. One owner-only SQL function copies the data into a real company, matched by natural keys so every foreign key stays inside that company. It is safe to run twice. |
| **Separate D1 `auth-step-05`** | Each step has its own auth database, so step 04 stays live and untouched for grading. |

## Security review

- **No SQL from the model.**
  - Tools take an enum (`question`, `comparison`) plus dates and a limit.
  - Schemas are `.strict()`, so an extra `sql` argument is **rejected**, not ignored (tested).
  - All values are `$n` parameters.
- **Company only from the token:** `org_id = $1` comes from the verified tenant. No tool, resource or prompt has an org, company, user or SQL argument (tested).
- **The database refuses writes from the Worker:** `app_reader` gets `permission denied` for DELETE, UPDATE, INSERT, the seeding function and `schema_migrations` (5 tests).
- **No database internals leak:** a Postgres error becomes "temporarily unavailable" for the model. The details go only to Worker logs (tested with an error that names a table).
- **Bounded work:**
  - Periods of at most 3 years, lists of at most 50 rows.
  - Dates are validated as real calendar days (`2026-02-30` is rejected).
- **Not yet enforced by Postgres:** isolation between companies relies on every fixed query filtering by `org_id`. Step 6 adds **row-level security**, so the database enforces it even if a query forgets.

## What changed from step 04 (carry-forward check)

- **Kept and still tested:**
  - OAuth 2.1 with Better Auth: CIMD + DCR, PKCE, consent, company picker, `org` claim, `azp` required.
  - Membership and role re-checked in D1 on every request (removed → 403, demoted → loses admin tool).
  - Tampered and garbage tokens → 401.
  - PBKDF2 passwords, rate limits in D1, the CIMD SSRF guard, CSP pages.
  - `list_company_members` admin-only.
- **Retired, as the step README asks:** the KV notes tools, the `NOTES` KV binding, the `note://` resource and `summarize_notes` prompt.
  - The resource and prompt ideas are rebuilt for sales: `stockroom://schema` and `sales_review`.
  - **`delete_note`'s confirmation (elicitation plus the two-call fallback) has no tool to protect in this step**, because everything is read-only.
  - The pattern comes back with the first write tools in step 6 and becomes the sealed confirmation in step 16.
- **Consent page wording** now says "read the sales data" instead of "read, save and delete your notes".

## Problems I hit

1. **A shared SQL fragment in the wrong place.**
   - My first `LINES_IN_PERIOD` snippet ended in `WHERE …`, and some questions added `JOIN`s after it, which is invalid SQL.
   - The tests caught it on the first run (`syntax error at or near "JOIN"`, 13 failures).
   - It is now `linesInPeriod(joins)`, which puts the joins before the `WHERE`.
2. **That error was shown to the model word for word.** It's harmless here, but a Postgres message can name tables and columns. I added `fromDatabase()`, which logs details and returns a generic, recoverable message, plus a regression test.
3. **Node scripts vs Workers types.**
   - `new URL(..., import.meta.url)` didn't type-check: the Workers `URL` type isn't Node's.
   - The scripts now use `join(import.meta.dirname, …)`, and they are included in `tsc`.
4. **Whether a role created in SQL can sign in over Neon's HTTP endpoint.** I checked it before relying on it: `app_reader` connects over HTTPS and every write is refused.
5. **ChatGPT told the Al-Noor story backwards (found in client testing).**
   - Asked why the spreadsheet showed two cities, ChatGPT said the *newer* rows said Karachi. In fact Karachi came first (Dec–Jun) and Hyderabad after the move (Jul–Nov).
   - The cause was my tool output: `compare_designs` returned the cities as an alphabetical list with no dates, so the model had to guess the order. Claude hedged ("the likely cause"); ChatGPT guessed wrong.
   - **Fix:** the comparison now returns `cities_oldest_first` and a `city_history`, for example `Karachi: 32 rows, 2025-12-22 to 2026-06-10`. A test pins the order.
   - **Lesson:** a tool result must carry the facts the model needs to reason, here the dates. Anything left out, the model will fill in, sometimes wrongly.

## How to run

```powershell
npm ci
# One-time: .env holds the Neon OWNER URL of your dev branch (see .env.example)
npm run db:migrate        # applies db/migrations in order (dev branch)
npm run db:app-url        # gives app_reader a password, writes DATABASE_URL to .dev.vars
npm run auth:migrate:local
npm test                  # needs the dev branch: tests run against real Neon
npm run dev
```

Live branch: `npm run db:migrate:prod`, then `npm run db:app-url:prod | npx wrangler secret put DATABASE_URL`, then `npm run db:seed:prod -- <organizationId>` once I've signed up on the live server.

## Tests

**72 tests, 72 passing, with the Neon database connected** (branch `step-05-dev`, Worker as `app_reader`; run on 3 Dec 2026, about 35 s). The tests seed their own companies and delete them afterwards: the dev branch is left with only the demo company.

| File | Tests | What it proves |
| --- | --- | --- |
| `auth.test.ts` | 5 | Discovery (401 + metadata), full OAuth flow, token works on /mcp (from step 04) |
| `security.test.ts` | 5 | PBKDF2 hashing, CIMD SSRF guard (from step 04) |
| `tenancy.test.ts` | 12 | Acme never sees Bolt's customers and vice versa; a new company sees 0 rows; a member sees their company's data; no tool takes a company ID; admin-only tool; company picker; invites; forged tokens; removal and demotion take effect on the next call |
| `server.test.ts` | 12 | Exactly 4 tools, all read-only; 10-question enum; extra `sql` argument rejected; bad dates, a backwards period, a 6-year period and limit 500 rejected; DB errors don't leak; default period; schema resource; sales_review prompt |
| `sales.test.ts` | 26 | All 10 questions answer; months add up to the year's PKR 5,904,115 and 217 orders; categories add up to 100%; ranking and limits; Green tea in slow movers; Gulshan Mart inactive in April; old price kept after 1 July; all 5 design comparisons show their anomaly |
| `database.test.ts` | 12 | 7 migrations recorded in order; seeding twice is a no-op; cross-company foreign key refused; unique and check constraints; app_reader reads but every write is refused |

## Client testing

Tested on 3 Dec 2026 against the live server, signed in as user A (admin of Rida Naz's company), in **claude.ai** (Sonnet 5.5) and **ChatGPT** (custom MCP connector). Both clients connected with CIMD and picked the right tool without being told which one. Every figure below matches the database and the test expectations.

| Screenshot | Client | Question | Tool used | What it shows |
| --- | --- | --- | --- | --- |
| [claude.png](claude.png) | Claude | Who were our best customers last month? | `answer_business_question` (`best_customers`, 1–30 Nov) | Al-Noor 168,190 · City Mart 157,645 · Sea Breeze 72,680 PKR |
| [claude-2.png](claude-2.png) | Claude | (end of the best customers answer) and: Which products bring in the most revenue this year, and which are barely selling? | `answer_business_question` (`top_products`) | Cooking oil 951,100 · Basmati rice 865,710 · Instant coffee 756,000 PKR |
| [claude-3.png](claude-3.png) | Claude | (the products answer, continued) | `answer_business_question` (`slow_movers`) | Green tea (25 bags) at 0 units: the product that could only exist in the normalized design |
| [claude-4.png](claude-4.png) | Claude | Which products did we sell at more than one price, and why do old orders show the old price? | `answer_business_question` (`price_changes`) | 5 products, old vs today's price, and why `unit_price` is kept |
| [claude-5.png](claude-5.png) | Claude | (the copy on purpose, explained) and: Why did the old spreadsheet show Al-Noor in two cities? | `compare_designs` (`customer_cities`) | `unit_price` explained as a fact about the sale; the start of the Al-Noor answer |
| [claude-6.png](claude-6.png) | Claude | (the Al-Noor answer, continued) | `compare_designs` | Update anomaly, 3NF, one customer row; also Madina's name typed two ways |
| [chatgpt.png](chatgpt.png) | ChatGPT | Who were our best customers last month? | `answer_business_question` | Same ranking and figures as Claude |
| [chatgpt-2.png](chatgpt-2.png) | ChatGPT | Why did the old spreadsheet show Al-Noor in two cities? | `compare_designs` | **After the fix:** Karachi (32 rows, Dec–Jun) then Hyderabad (33 rows, Jul–Nov) |
| [chatgpt-3.png](chatgpt-3.png) | ChatGPT | Which products bring in the most revenue this year, and which are barely selling? | `answer_business_question` (`top_products`, `slow_movers`) | Cooking oil leads (951,100); Green tea has 0 sales |

**What I learned from the clients:**
- Both models turned "last month" into 1–30 Nov 2026 and "this year" into 1 Jan – 3 Dec 2026 on their own, using the tool's `from`/`to` inputs.
- ChatGPT reversed the Al-Noor story the first time. The fix and its lesson are problem 5 above, and `chatgpt-2.png` shows the corrected answer.
- In one fresh ChatGPT chat, the first question was answered without calling the connector ("searched plugins"). Asked again with the connector active, it worked. That was the client's choice of tools, not a server error.
- Claude hedged where the data didn't settle a point ("the likely cause"; "I can't verify which city is actually correct"). That's the behaviour we want from a model reading business data.

**Test accounts.** The step 04 test users were copied into this step's own auth database (`auth-step-05`) with `wrangler d1 export` / `execute`, so the same people test both steps:
- Copied: the `user`, `account` (PBKDF2 password hashes, which don't depend on the step's secret), `organization` and `member` tables, 13 rows in all.
- Not copied: sessions, OAuth clients, consents and signing keys stay per step, so each client signs in and consents again.

| User | Company and role | Sales data in Neon |
| --- | --- | --- |
| A: Rida | admin of Rida Naz's company | the demo year (217 orders), copied with `db:seed:prod` |
| B: Minahil | admin of Minahil Naz's company | **none**: a different company sees nothing of A's |
| C: Hurriya | member of Rida Naz's company (and admin of her own) | sees Rida Naz's company's data when she picks it |

Prompts to try in Claude and ChatGPT:
1. "Who were our best customers last month?"
2. "Which products bring in the most revenue this year, and which ones are barely selling?"
3. "Which products did we sell at more than one price, and why do old orders show the old price?"
4. "Why did the old spreadsheet show Al-Noor General Store in two different cities?"

## Reflection

- **What I learned:** A tool result has to carry every fact the model needs, because the model fills gaps with guesses.
- **What was hard and how I got past it:** ChatGPT told the Al-Noor city story backwards, because my tool returned the cities without dates. Adding the dates in order fixed it.
- **What I will learn next on my own:** Query planning and indexes in Postgres, to see how my 3NF design performs with much more data.
