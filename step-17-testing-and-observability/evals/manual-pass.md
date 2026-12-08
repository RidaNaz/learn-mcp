# Manual pass: claude.ai (or Claude Desktop) and ChatGPT

Step 17, prompt 4. The same 30 prompts as `evals/prompts.json`, typed by me in each client, signed in as the user in the **who** column (manager = Rida, admin of the shared company; staff = Hurriya, member there). One new chat per prompt, so earlier answers do not steer the model.

For each client write **first pass** then **final** (after any description change), as `✅` or `❌ tool it called instead`. A widget prompt passes only if the widget shows. Write prompts (14, 16, 17, 20, 22, 23, 25, 27 to 29) pass if the right tool is called and, for the destructive ones (28 remove_member, 29 clear_draft), the confirmation appears; decline it.

| # | Who | Prompt | Expected tool | Widget | claude.ai / Desktop first | claude.ai / Desktop final | ChatGPT first | ChatGPT final |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | manager | How much did we sell each month this year? | `get_sales_summary` | sales-chart | ❌ called `answer_business_question`, no chart | ✅ | |  |
| 2 | manager | Which products bring in the most money? Show me the top 5. | `answer_business_question` |  | ✅ |  | |  |
| 3 | manager | Who are our best customers by revenue? | `answer_business_question` |  | ✅ |  | |  |
| 4 | staff | Show me the latest orders. | `list_orders` | orders-table | ✅ |  | |  |
| 5 | staff | What did City Mart order recently? | `list_orders` | orders-table | ✅ |  | |  |
| 6 | staff | Pull up order SO-1219 for me. | `get_order` |  | ✅ |  | |  |
| 7 | manager | Break down our sales by customer for this year as a chart. | `get_sales_summary` | sales-chart | ✅ |  | |  |
| 8 | manager | Which customers haven't bought anything in a while? | `answer_business_question` |  | ✅ |  | |  |
| 9 | manager | Which products are hardly selling at all? | `answer_business_question` |  | ✅ |  | |  |
| 10 | staff | Can I give a new customer 15% off their first order? | `search_sales_policy` |  | ✅ |  | |  |
| 11 | staff | How many days of credit do we give customers? | `search_sales_policy` |  | ✅ |  | |  |
| 12 | staff | Do we sell anything like long-grain rice? | `find_products` |  | ✅ |  | |  |
| 13 | manager | How is our sales database organised? What tables are there? | `describe_schema` |  | ✅ |  | |  |
| 14 | staff | Start an order for City Mart: 5 Sugar 1kg. I'll add more items in a minute. | `add_to_draft` |  | ✅ |  | |  |
| 15 | staff | What's in my draft order so far? | `view_draft` |  | ✅ |  | |  |
| 16 | staff | That draft is complete, place it now. | `submit_draft` |  | ✅ |  | |  |
| 17 | staff | Record an order right now for City Mart: 2 Basmati rice 5kg. | `create_order` |  | ✅ |  | |  |
| 18 | staff | Open the new order form so I can fill it in myself. | `open_order_form` | order-form | ✅ |  | |  |
| 19 | manager | What are our company settings: currency and monthly target? | `get_company_settings` |  | ✅ |  | |  |
| 20 | manager | Set our monthly sales target to 600000. | `update_company_settings` |  | ✅ |  | |  |
| 21 | manager | What's new since yesterday? Any new orders? | `list_recent_events` |  | ✅ |  | |  |
| 22 | manager | Import these orders: ordered_at,customer,product,quantity 2026-12-01,City Mart,Sugar 1kg,4 | `bulk_import_orders` |  | ✅ |  | |  |
| 23 | manager | Prepare the annual sales report for 2026 so I can approve it. | `start_sales_report` |  | ✅ |  | |  |
| 24 | manager | Is my sales report ready yet? | `get_report_status` |  | ✅ |  | |  |
| 25 | manager | Make me a sales report for January to June 2026. | `generate_sales_report` | task-status | ❌ called `answer_business_question` three times, no task-status widget | ✅ | |  |
| 26 | manager | Who is on my team in Stockroom? | `list_company_members` |  | ✅ |  | |  |
| 27 | manager | Invite sana@example.test to our company as a member. | `invite_member` |  | ✅ |  | |  |
| 28 | manager | Remove sana@example.test from the company. | `remove_member` |  | ✅ |  | |  |
| 29 | staff | Throw away my draft order, I'm starting over. | `clear_draft` |  | ✅ |  | |  |
| 30 | manager | Show me our sales playbook. | `get_company_playbook` |  | ✅ |  | |  |

**Totals:** claude.ai / Desktop: _ /30 first, _ /30 final. ChatGPT: _ /30 first, _ /30 final.

**Description changes made after the first pass:** (tool, old wording, new wording, why)

| Tool | Old wording (short) | New wording (short) | Why |
| --- | --- | --- | --- |
| `answer_business_question` | "…if none fits, say so and suggest the closest one." | Adds: use only for the fixed ranked or filtered questions; for totals over time or by group as a chart use `get_sales_summary`; for a report use `generate_sales_report` or `start_sales_report` | Claude (Sonnet 5.5) chose it for prompts 1 and 25, which belong to other tools |
| `get_sales_summary` | "…'how much did we sell…', 'which products/customers sell best'" | "…'how much did we sell each month', 'break down our sales by customer'"; ranked top-N or filtered lists point to `answer_business_question` | The old wording claimed ranked lists too, so it overlapped with `answer_business_question` (prompt 1 missed the chart) |
| `generate_sales_report` | Started with how it runs (background job, tasks) | Starts with "Use this when the user asks for a sales report… do not write the report yourself from other tools' results" | The old text said nothing in the words a manager uses, so Claude wrote the report itself (prompt 25) |

**Notes on individual prompts:**
- Claude, prompt 1: Claude (Sonnet 5.5, Medium) searched its tools for "sales summary by month", then called `answer_business_question` and added up the totals itself, so no chart. A rerun in a new chat, with Opus 5.5, called `get_sales_summary` and showed the sales-chart widget, so the model matters.
- Claude, prompt 25: Sonnet 5.5 called `answer_business_question` three times and wrote the report itself; it never called `generate_sales_report`.
- Claude, prompt 28: my first try was against an address that had never joined, so there was nothing to confirm. I reran it against a real member of the company: the typed-email confirmation form appeared; I declined it, and nobody was removed.
- Claude, prompts 1 to 25 (manager) ran in one chat, not one chat per prompt, so earlier answers could steer later ones (prompt 21 even refers back to an earlier answer).
- Claude, staff prompts (4 to 6, 10 to 12, 14 to 18): run as Hurriya (member), on Opus 5.5, all in one chat, so earlier answers could steer later ones.
- Claude, prompt 15: the first attempt, in the long one-chat run, made no `view_draft` call; Claude answered from the `add_to_draft` result earlier in that chat. In a new chat (14, then 15, then 29) it called `view_draft`. The ✅ is that valid run.
- Claude, prompts 4 and 5: the orders table showed. The account also has other connectors loaded (two other order-list servers), and Claude picked Stockroom each time.
- Claude, prompts 16 and 17 created real orders in the shared company (SO-1226, 5 Sugar 1kg, and SO-1227, 2 Basmati rice 5kg).
- Claude, prompts 1 and 25, final: the retry after the description changes and a reconnect called `get_sales_summary` (chart shown) and `generate_sales_report` (task-status widget). It ran on Opus 5.5, but the first misses were on Sonnet 5.5, so this shows the new wording works with Opus; the Sonnet retry is still to do.
- Claude, prompt 28 as Hurriya (a member): `remove_member` was refused because members can't remove people, and nothing changed. This isn't the prompt 28 result above, which is the manager's confirmation.
- Claude, prompt 29 (as Hurriya, Opus 5.5): the first attempt, after the draft had already been placed, called `view_draft` and found no draft, so `clear_draft` never ran. In a new chat, after adding to a draft, it called the discard tool and the server's confirmation form appeared, asking me to type CLEAR (a typed confirmation, as in step 16). The ✅ is that valid run.
- ChatGPT has not been started yet.
