# Review of the whole tool set (step 17, prompt 4)

31 tools have built up over 16 steps, each added for one step's lesson. This
review looks at them **together**, the way the model does: one list, one
question from the user, pick one. Each group below is a place where two or more
tools could answer the same words. The evidence column is filled from the
automated run (`evals/results/`) and the manual pass (`evals/manual-pass.md`).

**Nothing here has been changed.** Each row ends with my decision.

| # | Overlap | Tools | Words that could go either way | Proposal | Evidence | My decision |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Two ways to make a sales report | `start_sales_report` (step 13: one calendar year, a Workflow, then an admin approves) and `generate_sales_report` (step 14: any months, an MCP Task with a progress widget, the starter confirms) | "make me a sales report", "prepare the report" | Keep both but make the descriptions say *when*: year-end report that needs an admin's approval vs. any period, now. Or merge into one tool with an optional `needs_approval` | eval 23, 25 | |
| 2 | Two ways to sign off a report | `approve_report` (admin, step 13) and `confirm_sales_report` (starter, step 14) | "approve it", "yes, go ahead with the report" | Follows from 1. If merged, one sign-off tool | | |
| 3 | "What's new?" / "is it done?" | `list_recent_events`, `get_report_status`, `get_import_status`, and the Task status of `generate_sales_report` | "anything new?", "is it ready?", "did my import finish?" | Keep, but say in `list_recent_events` that it covers orders, imports and reports, and point to the status tools for one job | eval 21, 24 | |
| 4 | Three ways to place an order | `create_order` (one call), `add_to_draft` + `submit_draft` (over several messages), `open_order_form` (a widget) | "record an order for City Mart" | Keep all three (they serve different flows) but start each description with the flow it is for | eval 14, 16, 17, 18 | |
| 5 | Named questions vs. a grouped summary | `answer_business_question` (`best_customers`, `monthly_revenue`, …) and `get_sales_summary` (`group_by` customer, month, product; draws the chart) | "best customers", "sales each month" | Say in `answer_business_question` that charts by month, product or customer come from `get_sales_summary`; or drop the overlapping named questions | eval 1, 3, 7 | |
| 6 | Teaching tools a sales manager never needs | `compare_designs` (step 5: shows why 3NF matters) and `describe_schema` | "how is the data organised?" | Remove `compare_designs` from the production list (keep it in step 5), keep `describe_schema` | eval 13 | |
| 7 | Policy vs. playbook | `search_sales_policy` (rules: discounts, credit, returns) and `get_company_playbook` (how this company runs its monthly review) | "what's our policy on…", "how do we do things here" | Keep; say "rules a customer is held to" vs. "how the team works" | eval 10, 11, 30 | |
| 8 | A tool with one answer | `list_my_companies`: a token is for one company, so it lists one | "which company am I in?" | Keep (it explains how to switch), no change | | |

When a decision changes a tool, the step's tests and the cross-tenant suite's
`everyToolCall` list change in the same commit, and the eval is run again.
