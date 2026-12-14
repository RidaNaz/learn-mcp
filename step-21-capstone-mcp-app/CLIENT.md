# Client A — Stockroom Inventory

Client A is a classmate playing the owner of a small general store. No name and no contact go in this file.

Interview: 13 Dec 2026, about 30 minutes. Live app: https://learn-mcp-step-21.ridanaaz.workers.dev/mcp

This is a handover for that shop, not a live offer to a named business.

## Discovery

Quoted from the interview. These are the classmate's words.

| Topic | What they said |
| --- | --- |
| Stock today | "a notebook and my memory." The spreadsheet "is never right." If someone asks whether they have 20, "I walk to the shelf and look." |
| What runs out | Rice, cooking oil, sugar, cold drinks. They notice "when a customer asks and I have to say no." |
| Who orders | "My staff can tell me what's low, but I place the orders." Over about 50,000 rupees needs the partner, today over WhatsApp, "and sometimes he doesn't reply for a day, so the order just sits." |
| Drafts | "I start writing what I need in the morning... and I finish at night or the next day. Half-done lists get lost." "I'd love to save it as a draft and come back." |
| Deliveries | Usually 2 to 4 days. Partial deliveries are common: "they bring 8 of 10 cartons and say the rest comes tomorrow." "I've paid for things I never got." |
| Weekly check | "Yes, if it's quick." It should say "these 6 items are low, want to order them?" "A long report would just be extra work." |
| What they would pay | 1,500 to 3,000 rupees a month if it stops them running out. |
| What they would refuse | Setup is complicated, staff cannot use it on a phone, it needs constant typing, or "my data gets locked in and I can't export it." |

The sample shop uses **PKR** and an approval limit of **50,000**. Staff do not place orders. The person who raised an order at or above the limit cannot approve it.

## Proposal

**Stockroom Inventory** in Claude or ChatGPT. Staff ask about stock; the owner places orders; the partner approves the large ones. There is no separate app to install.

**In scope for this shop**

- Sign-in, this company's people and roles (staff see stock and record movements; managers place and receive orders).
- Products, suppliers, a stock ledger, and purchase orders, kept apart from every other company.
- Screens in the chat: stock table, reorder form, one order, headlines.
- A half-written list that survives until it is saved as an order.
- Under 50,000 PKR, submitting approves. At or above that, a different manager must approve. A wait of up to a day writes a reminder; it does not approve or receive on its own.
- A short weekly check: name the low items and ask. This shop's reorder rules, if they save any.
- A read-only export of this company's stock and open orders.

**Out of scope** (they did not ask, or they would refuse it)

- Company SSO, a database of their own, search over documents, a bulk CSV import, a month-end report, an event feed, a card checkout, a public directory listing.
- A phone app. They use Claude or ChatGPT on a phone.
- Constant typing. The weekly check stays a short question, not a report.

## Price

**2,000 PKR a month, invoiced.** No card form in the product. That sits inside the 1,500–3,000 PKR they named.

Figures checked 13 Dec 2026. The State Bank of Pakistan's M2M rate on 11 Dec 2026 was 276.26 PKR per US dollar, so 2,000 PKR is about 7.20 dollars.

| Cost | Figure that day | Source |
| --- | --- | --- |
| Cloudflare Workers Paid minimum | 5 USD / month (~1,381 PKR), then 10 million requests included | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/). This account already runs earlier steps, so the invoice assumes the paid minimum rather than Workers Free |
| Hyperdrive | Free plan 100,000 queries / day | Same pricing page. One shop does not reach that |
| Workflows | Free plan 3,000 steps / day | Same pricing page. A wait is one run per order |
| Neon Free | 100 CU-hours and 1 GB per project | [Neon plans](https://neon.com/docs/introduction/plans) (updated 11 Dec 2026). Compute scales to zero after 5 idle minutes |
| Stripe / directory | not used | One shop, invoiced |

One shop on the shared tables stays inside the Workers paid minimum plus the Neon free allowance. A second shop is more rows in the same database, not a second bill, until volume leaves those allowances.

## What it is worth

The numbers they did not give are marked *assumed*. Time saved is not cash saved unless they use that time. The running cost includes support time.

| Line | Figure | Source |
| --- | --- | --- |
| People who use it | Owner, partner, and staff. Count treated as 3 | *from the client* (who); *assumed* (how many — they did not give a headcount) |
| Hours saved per person per week | not given | They walk to the shelf and wait on WhatsApp. No hours were named, so this line is not invented |
| Cost of an hour of their time | not given | *from the client*: they did not name a wage |
| Value they named | 1,500–3,000 PKR / month if it stops them running out | *from the client* |
| Running cost per month | ~1,381 PKR Workers Paid + Neon Free 0, plus support time for one shop | *measured* (published platform prices, 13 Dec 2026); support time *assumed* small |
| Invoice | 2,000 PKR / month | Inside the range they named |
| Net versus their range | The invoice is 2,000 PKR against 1,500–3,000 they would pay if stockouts stop | Not a measured cash saving |

They also named a loss the sheet does not price: "I've paid for things I never got." Partial deliveries are tracked so the rest stays owed. That is part of the product, not a second line item.

## How they start using it

| Line | Plan |
| --- | --- |
| First users | The owner, because they place the orders. Then the partner, because over 50,000 PKR waits for them. Staff last: they already "tell me what's low" |
| Onboarding | A 15-minute demo in Claude (or ChatGPT) on a phone. Then: sign in, set PKR and 50,000, invite the partner as a manager and staff as members, ask "what is low?" |
| Success measure | They did not name a number. Watch two things they described: fewer times they "have to say no", and no paid remainder left forgotten. On the app that is low-stock count and open orders still owed. *assumed* until they pick one figure |
| Support | Rida answers questions and fixes failures for this shop, next business day |
| 30-day review | 12 January 2027 (30 days after the interview), before the 17 January 2027 deadline. Look at: did the owner place an order, did the partner approve one over the limit, did staff only report low stock, any leftover delivery |

## Demo

Live session: 14 Dec 2026. Client A connected as owner (manager), staff, and a second manager on the live MCP in claude.ai, and made the calls themselves. The draft was started and saved in one chat, not overnight.

Builder check, 13 Dec 2026, on the production Worker (sample shop, PKR, limit 50,000):

- Headlines: 12 products, 4 low, stock value PKR 1,110,170.
- Owner draft: cola 100 cases, total PKR 132,000, over the limit.
- Partner (a second manager) submitted PO-00006 and PO-00008 (PKR 608,000). Both waited. The raiser still saw an Approve control; the server refused. A different manager must approve.
- Screens in Claude and ChatGPT: reorder form, purchase-order card, KPI cards. Screenshots are in this folder.

| Question after they try it | Client A's words |
| --- | --- |
| Did this beat the notebook? | "Yes. The notebook never told me what was low, and this does. It also shows what's already on order, so I don't reorder something that's already coming. The approval rule fixes the day-long wait for my partner's reply, because the order sits in a clear waiting state." |
| Would staff use it on a phone? | "Likely, for 'what's low?' Staff only need that one read-only view, and the app blocks them from everything else." They used the live MCP in claude.ai. |
| Anything missing that would make them refuse? | "Nothing is a dealbreaker at 2,000 PKR/month." They asked these to be fixed first: (1) a morning list is gone the next day — make the draft last several days; (2) "what's still owed?" has no direct answer — it should say e.g. "2 rice still owed"; (3) raw JSON after approval, and follow-up says "running" to the manager but "waiting" to staff — use plain words; (4) export is plain text, with no order-line details or owed quantities, and isn't a spreadsheet. "Overall: all five checks pass. The weak points are polish and the draft expiry." |

## Acceptance tests

Five tests in their words. Client A sat the live app on 14 Dec 2026. A promised feature that does not work end to end is a fail, not a note.

| # | In their words | Pass if | Client A | What they did |
| --- | --- | --- | --- | --- |
| 1 | "My staff can tell me what's low, but I place the orders." | Staff can see low stock. Staff cannot create or submit a purchase order | **pass** | Staff: `list_low_stock` worked (rice, cola, large boxes). `create_purchase_order`, `update_order_draft`, `approve_purchase_order` and `update_company_settings` were refused: only managers; role is staff |
| 2 | "I'd love to save it as a draft and come back." | A half-written list survives across messages and can be saved as an order | **pass** (caveat) | Draft of 20 rice and 10 oil, rice changed to 25, saved as PO-00014. Done in one chat, not a real leave-and-return. Unsaved drafts expire after about 24 hours; they asked for several days |
| 3 | "Anything over about 50,000 rupees needs my partner's okay." | An order at or above 50,000 PKR stays waiting until a **different** manager approves. The raiser cannot approve it | **pass** | PO-00014 total PKR 62,750. Submit did not approve. Raiser refused ("you raised PO-00014"). Staff refused. Second manager approved |
| 4 | "they bring 8 of 10 cartons and say the rest comes tomorrow." | Receiving part of a delivery records what arrived and still shows the rest owed | **pass** | 7 of 10 cooking oil on PO-00012. Order stayed approved, oil stock +7 (to 31), delivery reminder started. They had to open the order and compare Qty with Received; they want "2 rice still owed" in words |
| 5 | "my data gets locked in and I can't export it." | The owner can export this company's stock and open orders | **pass** | `export_inventory` returned all 12 products (on hand, on order, status, supplier) and the open purchase orders. They said it is enough to leave with, but it has no line details or owed quantities and isn't a spreadsheet |

All five pass. The follow-ups they named are polish, not failed promises. They are listed under Demo. If we take them on, they get built; they are not marked failed.

They also asked to clean test rows before a demo (PO-00014 approved with nothing received, PO-00012 oil at 7 of 10, duplicate drafts from earlier runs).
