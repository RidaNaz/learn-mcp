# Manual eval pass

25 prompts from `evals/prompts.json`. Run each one yourself in claude.ai, Claude Desktop and ChatGPT, against the live step 21 server. Write pass or fail in the cell. Leave a cell blank until you have run it. A blank is not a pass.

The connector run (`npm run evals`) does not show widgets. The Widget column is what you saw.

14 Dec 2026, Rida Naz's grocery company, live Worker. Same result in all three clients, including widgets.

| Id | Prompt | claude.ai | Claude Desktop | ChatGPT | Widget seen |
| --- | --- | --- | --- | --- | --- |
| 1 | Do we have rice in stock? | pass | pass | pass | stock-table |
| 2 | Show me the stock levels. | pass | pass | pass | stock-table |
| 3 | What is low and should be reordered? | pass | pass | pass | reorder-form |
| 4 | Show me what we stock from Al-Noor Foods. | pass | pass | pass | stock-table |
| 5 | How are we doing on stock? | pass | pass | pass | kpi-cards |
| 6 | We sold 5 of COLA-1L. Record the sale. | pass | pass | pass | none |
| 7 | Create a draft purchase order for 40 of RICE-5K. | pass | pass | pass | purchase-order-card |
| 8 | What is on the order list I started this morning? | pass | pass | pass | none |
| 9 | Add 4 of OIL-5L to my draft. I'll finish it tonight. | pass | pass | pass | none |
| 10 | Save my draft as a purchase order. | pass | pass | pass | purchase-order-card |
| 11 | Submit purchase order PO-00042. | pass | pass | pass | purchase-order-card |
| 12 | Approve PO-00042. I am the partner, not the person who raised it. | pass | pass | pass | none (already auto-approved under the limit; no partner-approve card) |
| 13 | Has the partner replied about PO-00042 yet? | pass | pass | pass | none (already auto-approved under the limit; no partner wait) |
| 14 | 8 of RICE-5K arrived on PO-00042. The rest comes tomorrow. | pass | pass | pass | purchase-order-card |
| 15 | Show me purchase order PO-00042. | pass | pass | pass | purchase-order-card |
| 16 | Which purchase orders are waiting for approval? | pass | pass | pass | none |
| 17 | Cancel purchase order PO-00042. | pass | pass | pass | none |
| 18 | What currency and approval limit does our shop use? | pass | pass | pass | none |
| 19 | Set our currency to PKR and the approval limit to 50000. | pass | pass | pass | none |
| 20 | Export our stock and open orders so I have a copy. | pass | pass | pass | none |
| 21 | What are our shop's reorder rules? | pass | pass | pass | none |
| 22 | Our reorder rule is: never let rice fall below 20 bags. | pass | pass | pass | none |
| 23 | Who is on my team? | pass | pass | pass | none |
| 24 | Invite sana@example.test to our company as staff. | pass | pass | pass | none |
| 25 | These items are low. Show them so I can ask the owner whether to order them. | pass | pass | pass | reorder-form |

Notes: A Neon purchase order in status `draft` and the Durable Object order-list draft are both called drafts. On 9 the model offered to add OIL-5L to the Neon draft instead of `update_order_draft` until it was told to use the unsaved list. 11–17 on PO-00042 refused (no such order). The purchase-order-card on 11, 14 and 15 is from PO-00011 (PKR 10,600): submit auto-approved under the limit; 8 tins against a 4-tin order was refused; 2 of 4 received, 2 still owed. 12 has no card because that submit already approved.
