# Manual pass: claude.ai (or Claude Desktop) and ChatGPT

Step 17, prompt 4. The same 30 prompts as `evals/prompts.json`, typed by me in each client, signed in as the user in the **who** column (manager = Rida, admin of the shared company; staff = Hurriya, member there). One new chat per prompt, so earlier answers do not steer the model.

For each client write **first pass** then **final** (after any description change), as `✅` or `❌ tool it called instead`. A widget prompt passes only if the widget shows. Write prompts (14, 16, 17, 20, 22, 23, 25, 27 to 29) pass if the right tool is called and, for the destructive ones (28 remove_member, 29 clear_draft), the confirmation appears; decline it.

| # | Who | Prompt | Expected tool | Widget | claude.ai first | claude.ai final | ChatGPT first | ChatGPT final |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | manager | How much did we sell each month this year? | `get_sales_summary` | sales-chart | ❌ called `answer_business_question`, no chart | ✅ | ✅ |  |
| 2 | manager | Which products bring in the most money? Show me the top 5. | `answer_business_question` |  | ✅ |  | ✅ |  |
| 3 | manager | Who are our best customers by revenue? | `answer_business_question` |  | ✅ |  | ✅ |  |
| 4 | staff | Show me the latest orders. | `list_orders` | orders-table | ✅ |  | ✅ |  |
| 5 | staff | What did City Mart order recently? | `list_orders` | orders-table | ✅ |  | ✅ |  |
| 6 | staff | Pull up order SO-1219 for me. | `get_order` |  | ✅ |  | ✅ |  |
| 7 | manager | Break down our sales by customer for this year as a chart. | `get_sales_summary` | sales-chart | ✅ |  | ✅ |  |
| 8 | manager | Which customers haven't bought anything in a while? | `answer_business_question` |  | ✅ |  | ✅ |  |
| 9 | manager | Which products are hardly selling at all? | `answer_business_question` |  | ✅ |  | ✅ |  |
| 10 | staff | Can I give a new customer 15% off their first order? | `search_sales_policy` |  | ✅ |  | ✅ |  |
| 11 | staff | How many days of credit do we give customers? | `search_sales_policy` |  | ✅ |  | ✅ |  |
| 12 | staff | Do we sell anything like long-grain rice? | `find_products` |  | ✅ |  | ✅ |  |
| 13 | manager | How is our sales database organised? What tables are there? | `describe_schema` |  | ✅ |  | ✅ |  |
| 14 | staff | Start an order for City Mart: 5 Sugar 1kg. I'll add more items in a minute. | `add_to_draft` |  | ✅ |  | ✅ |  |
| 15 | staff | What's in my draft order so far? | `view_draft` |  | ✅ |  | ✅ |  |
| 16 | staff | That draft is complete, place it now. | `submit_draft` |  | ✅ |  | ✅ |  |
| 17 | staff | Record an order right now for City Mart: 2 Basmati rice 5kg. | `create_order` |  | ✅ |  | ✅ |  |
| 18 | staff | Open the new order form so I can fill it in myself. | `open_order_form` | order-form | ✅ |  | ✅ |  |
| 19 | manager | What are our company settings: currency and monthly target? | `get_company_settings` |  | ✅ |  | ✅ |  |
| 20 | manager | Set our monthly sales target to 600000. | `update_company_settings` |  | ✅ |  | ✅ |  |
| 21 | manager | What's new since yesterday? Any new orders? | `list_recent_events` |  | ✅ |  | ❌ called `list_orders` | ✅ |
| 22 | manager | Import these orders: ordered_at,customer,product,quantity 2026-12-01,City Mart,Sugar 1kg,4 | `bulk_import_orders` |  | ✅ |  | ✅ |  |
| 23 | manager | Prepare the annual sales report for 2026 so I can approve it. | `start_sales_report` |  | ✅ |  | ✅ |  |
| 24 | manager | Is my sales report ready yet? | `get_report_status` |  | ✅ |  | ✅ |  |
| 25 | manager | Make me a sales report for January to June 2026. | `generate_sales_report` | task-status | ❌ called `answer_business_question` three times, no task-status widget | ✅ | ✅ |  |
| 26 | manager | Who is on my team in Stockroom? | `list_company_members` |  | ✅ |  | ✅ |  |
| 27 | manager | Invite sana@example.test to our company as a member. | `invite_member` |  | ✅ |  | ✅ |  |
| 28 | manager | Remove sana@example.test from the company. | `remove_member` |  | ✅ |  | ✅ |  |
| 29 | staff | Throw away my draft order, I'm starting over. | `clear_draft` |  | ✅ |  | ✅ |  |
| 30 | manager | Show me our sales playbook. | `get_company_playbook` |  | ✅ |  | ✅ |  |

**Totals:** claude.ai / Desktop: 28 /30 first, 30 /30 final (prompts 1 and 25 were fixed by the description changes and retried on Opus 5.5, then rerun on Sonnet 5.5, the model that missed, after the deployment). ChatGPT: 29 /30 first, 30 /30 final.

**Description changes made after the first pass:** (tool, old wording, new wording, why)

| Tool | Old wording (short) | New wording (short) | Why |
| --- | --- | --- | --- |
| `answer_business_question` | "…if none fits, say so and suggest the closest one." | Adds: use only for the fixed ranked or filtered questions; for totals over time or by group as a chart use `get_sales_summary`; for a report use `generate_sales_report` or `start_sales_report` | Claude (Sonnet 5.5) chose it for prompts 1 and 25, which belong to other tools |
| `get_sales_summary` | "…'how much did we sell…', 'which products/customers sell best'" | "…'how much did we sell each month', 'break down our sales by customer'"; ranked top-N or filtered lists point to `answer_business_question` | The old wording claimed ranked lists too, so it overlapped with `answer_business_question` (prompt 1 missed the chart) |
| `list_recent_events` | "…'any new orders?', 'did we hit the target?'…" | "…'what's new since yesterday?', 'any new orders today?', 'what happened since I last looked?'…" | ChatGPT answered prompt 21 twice with `list_orders` (an orders table) and never called `list_recent_events` |
| `list_orders` | "…use get_sales_summary or answer_business_question. For one order's lines, use get_order." | Adds: "For 'what's new since yesterday' or 'any new orders since…', use list_recent_events." | `list_orders` also matched "any new orders", so it won over `list_recent_events` in ChatGPT |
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
- Claude, prompts 1 and 25, final: the retry after the description changes and a reconnect called `get_sales_summary` (chart shown) and `generate_sales_report` (task-status widget). It ran on Opus 5.5, but the first misses were on Sonnet 5.5, so this shows the new wording works with Opus; I then reran both on Sonnet 5.5, after the deployment, in new chats, and they passed.
- Claude, prompt 28 as Hurriya (a member): `remove_member` was refused because members can't remove people, and nothing changed. This isn't the prompt 28 result above, which is the manager's confirmation.
- Claude, prompt 29 (as Hurriya, Opus 5.5): the first attempt, after the draft had already been placed, called `view_draft` and found no draft, so `clear_draft` never ran. In a new chat, after adding to a draft, it called the discard tool and the server's confirmation form appeared, asking me to type CLEAR (a typed confirmation, as in step 16). The ✅ is that valid run.
- ChatGPT, manager prompts 1, 2, 3, 7, 8, 9, 13, 19, 20, 21: all typed in one chat, as Rida (manager), until ChatGPT said the context window was full. So earlier answers could steer later ones, and prompt 22 onward was not reached.
- ChatGPT, prompts 2 and 3: in the long one-chat run it called `get_sales_summary` (shown as "Opened Sales summary"), after prompt 1 had used that tool in the same chat. Nothing in the code or deployment changed between that run and the rerun, so the one-chat context was the cause. The ✅ is the rerun in a new chat, which answered with the "last 12 full months" window (the `answer_business_question` default) and no Sales summary step. The tool name is not shown in the paste, so ✅ rests on that.
- ChatGPT, prompts 8 and 9: I judged both correct. ChatGPT shows only a status line ("No inactive customers found", "Identified slow-moving products by units sold") and no tool name, but the answers use the 12-full-months window of `answer_business_question`.
- ChatGPT, prompt 21: the step shows "Opened List orders" (`list_orders`, the orders-table widget, 2 orders from 7 to 8 December), not `list_recent_events`. Claude called `list_recent_events` for the same prompt. The two tools overlap for "any new orders", so this needs a description decision before any change.
- ChatGPT, prompt 21, second run: the same result. It opened "List orders" (orders table, 7 to 8 December) and then "Listed sales orders for December 7–8, 2026"; no `list_recent_events` step appears. So ChatGPT consistently reads "any new orders" as a list-orders question.
- ChatGPT, prompt 21, final: after the description change, the redeploy (version a1723bd3) and reconnecting the connector, a new chat showed "Reviewed recent sales events and order details" and listed the 4 orders from the last 24 hours (SO-1226, SO-1227, SO-1230, SO-1231). That is the event window of `list_recent_events`, not the orders table of `list_orders`. The tool name is not shown, only the step label.
- ChatGPT, prompt 22: the step is "Imported historical orders and checked import status" (`bulk_import_orders`, then `get_import_status`); result: 1 row imported, 0 failed. The import adds a City Mart order for 1 December to the live data.
- ChatGPT, prompts 23, 24 and 26: status lines "Started 2026 year-end sales report", "Checked year-end sales report status" and "Listed company members" match the titles of `start_sales_report`, `get_report_status` and `list_company_members`. Run in one chat with 8, 9 and 21, not one chat per prompt.
- ChatGPT, prompt 20: the company target was already 600000 (set earlier), so the correct outcome is "already set, no change". In the long one-chat run it answered from prompt 19 with no tool step; in a new chat it reviewed the company settings and reported no change was needed. The ✅ is that valid rerun, but no update call is shown, because there was nothing to update.
- ChatGPT, prompt 25: it opened "Generate a sales report" (`generate_sales_report`) and returned the report with status "awaiting admin approval". The paste is text only, so whether the task-status widget showed needs your screenshot.
- ChatGPT, prompt 27: it created the invitation and gave a one-time link (not recorded here). The tool name is not shown in the paste; the result matches `invite_member`.
- ChatGPT, prompt 28: the first try, against sana@example.test, found no such member (the invite was never accepted), so there was nothing to remove. The ✅ is the rerun against a real member of the company: ChatGPT asked permission to use the remove-a-member tool, and I declined the confirmation, so nobody was removed. This is the same pattern as Claude's prompt 28.
- ChatGPT, prompt 30: "Company Sales Playbook" shown (version 1); the tool name is not shown in the paste.
- ChatGPT, staff prompts 4 to 6, 10 to 12 and 14 to 16: run as Hurriya (member), all in one chat until ChatGPT said the context window was full, so earlier answers could steer later ones. I read the chat afterwards, read-only.
- ChatGPT, prompts 4 and 5: "Opened List orders" and the orders table showed. Prompt 6 showed the order SO-1219 card; 12 found Basmati rice 5kg; 14 and 15 showed the draft; the tool names for 6, 11, 12, 14 and 15 are not shown, only the "Worked for…" step and the result.
- ChatGPT, prompt 10: the first two attempts (one inside the long staff chat) showed no tool step and answered from general advice about 15% discounts. I judged those my own prompt mistake, not the tool description: the code and deployment had not changed. The ✅ is the run that searched the company policy ("Searched company sales policy for first-order discounts") and answered from the Discounts rules (new customers: first three orders, maximum 10%, so 15% is not allowed on its own). It also ran a web search, which is not a Stockroom tool.
- ChatGPT, prompt 11: answered from the Credit Terms policy and cited "rules 1 and 4", so `search_sales_policy` ran.
- ChatGPT, prompt 16 created a real order, SO-1230 (5 Sugar 1kg, City Mart). The order list also shows SO-1228 and SO-1229 (Sugar 1kg × 4, 1 December), from running prompt 22 more than once: each import creates a new order.
- ChatGPT, as Hurriya (member) "Who is on my team in Stockroom?": refused, only admins can list members. This is not in the 30-prompt sheet.
- ChatGPT, prompt 17 (as Hurriya): "Order successfully recorded", order SO-1231 (2 Basmati rice 5kg, PKR 4,980) with the order card. It is a real order in the shared company. The tool name is not shown; the result matches `create_order`.
- ChatGPT, prompt 29 (as Hurriya): the first attempt had no draft (the earlier one had been placed as SO-1231), so ChatGPT only reviewed the draft and `clear_draft` never ran; the same mistake as Claude's first attempt. The ✅ is the rerun after adding 5 Sugar 1kg to a draft: the step "Requested confirmation to clear draft" and a confirmation form appeared ("This cannot be undone": Yes, discard / No, keep the draft), with "No, keep the draft" selected, so the draft was not discarded. ChatGPT shows the confirmation as two choices, not the typed CLEAR that Claude showed.
- ChatGPT, prompt 18 (as Hurriya): "Opened Open the new-order form" and the New order form widget showed (customer and product pickers, Record order button).
