# Manual pass: claude.ai (or Claude Desktop) and ChatGPT

Step 17, prompt 4. The same 30 prompts as `evals/prompts.json`, typed by me in each client, signed in as the user in the **who** column (manager = Rida, admin of the shared company; staff = Hurriya, member there). One new chat per prompt, so earlier answers do not steer the model.

For each client write **first pass** then **final** (after any description change), as `✅` or `❌ tool it called instead`. A widget prompt passes only if the widget shows. Write prompts (14, 16, 17, 20, 22, 23, 25, 27 to 29) pass if the right tool is called and, for the destructive ones (28 remove_member, 29 clear_draft), the confirmation appears; decline it.

| # | Who | Prompt | Expected tool | Widget | claude.ai / Desktop first | claude.ai / Desktop final | ChatGPT first | ChatGPT final |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | manager | How much did we sell each month this year? | `get_sales_summary` | sales-chart |  |  |  |  |
| 2 | manager | Which products bring in the most money? Show me the top 5. | `answer_business_question` |  |  |  |  |  |
| 3 | manager | Who are our best customers by revenue? | `answer_business_question` |  |  |  |  |  |
| 4 | staff | Show me the latest orders. | `list_orders` | orders-table |  |  |  |  |
| 5 | staff | What did City Mart order recently? | `list_orders` | orders-table |  |  |  |  |
| 6 | staff | Pull up order SO-1219 for me. | `get_order` |  |  |  |  |  |
| 7 | manager | Break down our sales by customer for this year as a chart. | `get_sales_summary` | sales-chart |  |  |  |  |
| 8 | manager | Which customers haven't bought anything in a while? | `answer_business_question` |  |  |  |  |  |
| 9 | manager | Which products are hardly selling at all? | `answer_business_question` |  |  |  |  |  |
| 10 | staff | Can I give a new customer 15% off their first order? | `search_sales_policy` |  |  |  |  |  |
| 11 | staff | How many days of credit do we give customers? | `search_sales_policy` |  |  |  |  |  |
| 12 | staff | Do we sell anything like long-grain rice? | `find_products` |  |  |  |  |  |
| 13 | manager | How is our sales database organised? What tables are there? | `describe_schema` |  |  |  |  |  |
| 14 | staff | Start an order for City Mart: 5 Sugar 1kg. I'll add more items in a minute. | `add_to_draft` |  |  |  |  |  |
| 15 | staff | What's in my draft order so far? | `view_draft` |  |  |  |  |  |
| 16 | staff | That draft is complete, place it now. | `submit_draft` |  |  |  |  |  |
| 17 | staff | Record an order right now for City Mart: 2 Basmati rice 5kg. | `create_order` |  |  |  |  |  |
| 18 | staff | Open the new order form so I can fill it in myself. | `open_order_form` | order-form |  |  |  |  |
| 19 | manager | What are our company settings: currency and monthly target? | `get_company_settings` |  |  |  |  |  |
| 20 | manager | Set our monthly sales target to 600000. | `update_company_settings` |  |  |  |  |  |
| 21 | manager | What's new since yesterday? Any new orders? | `list_recent_events` |  |  |  |  |  |
| 22 | manager | Import these orders: ordered_at,customer,product,quantity 2026-12-01,City Mart,Sugar 1kg,4 | `bulk_import_orders` |  |  |  |  |  |
| 23 | manager | Prepare the annual sales report for 2026 so I can approve it. | `start_sales_report` |  |  |  |  |  |
| 24 | manager | Is my sales report ready yet? | `get_report_status` |  |  |  |  |  |
| 25 | manager | Make me a sales report for January to June 2026. | `generate_sales_report` | task-status |  |  |  |  |
| 26 | manager | Who is on my team in Stockroom? | `list_company_members` |  |  |  |  |  |
| 27 | manager | Invite sana@example.test to our company as a member. | `invite_member` |  |  |  |  |  |
| 28 | manager | Remove sana@example.test from the company. | `remove_member` |  |  |  |  |  |
| 29 | staff | Throw away my draft order, I'm starting over. | `clear_draft` |  |  |  |  |  |
| 30 | manager | Show me our sales playbook. | `get_company_playbook` |  |  |  |  |  |

**Totals:** claude.ai / Desktop: _ /30 first, _ /30 final. ChatGPT: _ /30 first, _ /30 final.

**Description changes made after the first pass:** (tool, old wording, new wording, why)
