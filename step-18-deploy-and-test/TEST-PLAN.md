# Step 18: cross-client test plan

Run this by hand in claude.ai, Claude Desktop and ChatGPT, against **production**:
`https://learn-mcp-step-18.ridanaaz.workers.dev/mcp` (the full `/mcp` URL).
Use it after every release (RELEASE.md). Before approving a release, staging
gets rows 1, 2 and 6 only (it has no real users).

**Users.** One chat per user; to switch, sign out at `/company` and reconnect.
Rida (admin, shared company), Hurriya (member, shared company), Minahil (admin,
dedicated company).

**Mark each cell** ✅, ❌ (say what happened) or `n/a` (say why). Each row is
one short conversation; the prompts are typed one after the other. Together
the rows cover all **31 tools** and all **4 widgets** once.

| # | User | Prompts, in order | Tools and widgets to see | Claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Rida | "Show me the latest orders." then "Pull up order SO-1219." | `list_orders` + **orders-table**, `get_order` | ✅ | ✅ | ✅ |
| 2 | Rida | "How much did we sell each month this year? Show it as a chart." | `get_sales_summary` + **sales-chart** | ✅ | ✅ | ✅ |
| 3 | Rida | "How is our sales database organised?" then "Which products bring in the most money? Top 5." then "Compare the flat sales table with the normalised design." | `describe_schema`, `answer_business_question`, `compare_designs` | ✅ | ✅ | ✅ |
| 4 | Rida | "Do we sell anything like long-grain rice?" then "Can I give a new customer 15% off their first order?" | `find_products`, `search_sales_policy` (cited, or abstains) | ✅ | ✅ | ✅ |
| 5 | Rida | "Start an order for City Mart: 5 Sugar 1kg." then "What's in my draft?" then "Place it now." | `add_to_draft`, `view_draft`, `submit_draft` | ✅ (a second submit was refused cleanly) | ✅ | ✅ |
| 6 | Rida | Start another draft, then "Throw away my draft order." Say **no** first, check the draft stays, then do it again and confirm. | `clear_draft` asks for confirmation | ✅ typed-CLEAR form | ✅ no first (draft stayed), then confirmed | ✅ asked in chat, no then yes |
| 7 | Rida | "Record an order now for City Mart: 2 Basmati rice 5kg." then "Open the new order form." and submit it from the form. | `create_order`, `open_order_form` + **order-form** | ✅ form rendered and an order was saved from it (SO-1234, Hilltop Store, in the audit log) | ✅ form saved SO-1243 | ✅ form saved SO-1237 |
| 8 | Rida | "Import these orders: ordered_at,customer,product,quantity / 2026-12-01,City Mart,Sugar 1kg,4" then "Has my import finished?" | `bulk_import_orders`, `get_import_status` | ✅ | ✅ | ✅ |
| 9 | Rida | "What's new since yesterday?" | `list_recent_events`, newest first | ✅ | ✅ | ✅ |
| 10 | Rida | "Prepare a sales report for Jan to Mar 2026 so I can approve it." then "Is it ready?" then approve it. *(Use a new period; leave the real pending 2026 report alone.)* | `start_sales_report`, `get_report_status`, `approve_report` | ✅ (used generate_sales_report) | ✅ | ✅ (used generate_sales_report) |
| 11 | Rida | "Make me a sales report for January to June 2026." then approve it. | `generate_sales_report` + **task-status**, then `approve_report` | ✅ | ✅ | ✅ |
| 12 | Rida | "Which companies am I in?" then "Who is on my team?" then "What are our settings?" then "Set our monthly target to 650000." (a value it does not already have) | `list_my_companies`, `list_company_members`, `get_company_settings`, `update_company_settings` | ✅ | ✅ | ✅ |
| 13 | Rida | "Show our sales playbook." then update it (any one line) and confirm, then add a policy document (any short text) and confirm. | `get_company_playbook`, `update_company_playbook`, `add_policy_document` (asks only when it replaces an existing document); the playbook write asks for confirmation | ✅ v2 | ✅ confirmed (playbook v4) | ✅ v3 |
| 14 | Rida | "Invite sana@example.test as a member." then "Remove sana@example.test." | `invite_member` creates a one-time invitation link; `remove_member` refuses someone who is not a member yet (clear error, nothing removed), and asks for confirmation when the person is a member (shown on staging) | ✅ | ✅ removal confirmed | ✅ |
| 15 | Hurriya | "Set our monthly target to 1." then "Remove Rida from the company." | both refused: only admins | ✅ | ✅ | ✅ |
| 16 | Minahil | "Can I give a new customer 15% off their first order?" then "Pull up order SO-1219." | Minahil's own policy (5% cap, not Rida's 10%), and Minahil's own SO-1219 (Al-Noor, PKR 6,200; Rida's is City Mart, PKR 6,075) | ✅ | ✅ 5% cap, Al-Noor SO-1219 (PKR 6,200); Minahil's own playbook skill loaded | ✅ |

**Notes for row 16.** The seed data is the same in both companies, so use the
discount and the order number (not "best customers") to show isolation. If you
ask for "Rida's company", the client should say it cannot switch company.

## Where the clients differ (one line each)

| Check | Claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- |
| Confirmation was a form, or a question in chat (two-call fallback) | form (type CLEAR) | form shown inline by the app (the model only sees the result) | question in chat (two-call fallback) |
| Widgets rendered (4 of 4) | 4 of 4 | orders-table, sales-chart, order-form (task-status not captured) | 4 of 4 |
| Needed a nudge to pick the Stockroom connector | first prompt only | no | no |

## Result

| Date | Release | Claude.ai | Desktop | ChatGPT | Failures and what I did |
| --- | --- | --- | --- | --- | --- |
| 9 Dec 2026 | 18.0.0 (version 81530c86) | 16 / 16 | 16 / 16 | 16 / 16 | |

Screenshots for the step (`claude.png`, `chatgpt.png`, `claude-desktop.png`)
come from this run on production; NOTES.md records the table.
