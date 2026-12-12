---
name: monthly-sales-review
description: Prepare a monthly sales review of the signed-in user's company with the Stockroom tools - the month's revenue against the trend, best and weakest products and customers, a chart and a short narrative with recommendations. Use it when the user asks for a monthly (or "last month's") sales review, report, recap or performance summary.
---

# Monthly sales review

A review of ONE month of the user's own company, built only from the
Stockroom tools. Every figure comes from a tool result; if a tool returns no
data, say so rather than estimating.

## 1. Settle the month

- "Last month", or no month given: the last full calendar month before today.
- Work out its first and last day (`from` and `to`, YYYY-MM-DD, both included).
  Use the same `from` and `to` in every call below.
- Say the month at the top of the review.

## 2. Gather the figures (in this order)

1. `get_dashboard_overview` with the month's `from` and `to`. This draws the KPI
   CARDS widget: the month's revenue, orders, average order, best product and
   best customer, each against the month before. Use these figures for part 1
   of the review.
2. `get_sales_summary` with `group_by: "month"` and NO period: the last 12 full
   months. This draws the CHART widget; it is the one chart of the review. Read
   the reviewed month's orders and revenue from it, and the month before, for
   the change.
3. `get_sales_summary` with `group_by: "product"`, the month's `from` and `to`,
   `limit: 5`: best-selling products.
4. `get_sales_summary` with `group_by: "customer"`, the same period, `limit: 5`:
   best customers.
5. `answer_business_question` with `slow_movers`, then with
   `inactive_customers`, for the same period: what to promote and whom to call.
6. `get_company_settings`: the large-sale threshold. If it is set, call
   `list_orders` for the month with `limit: 10` and pick the orders at or above
   the threshold. This draws the orders TABLE. Skip it if no threshold is set.

Don't call `list_orders` page after page to add up totals: the summaries above
already have them.

## 3. If the company has a playbook

If the `company-playbook` skill is available, load it and compare the month
with each of its sales targets, and list the sign-off steps that apply to any
recommendation. If it isn't available, skip this and don't invent targets.

## 4. Write the review

Follow `references/review-template.md`: five short parts, under about 250 words
in all, with amounts in PKR as the tools returned them.

## Rules

- Only this company's data: these tools only see the signed-in company. Never
  compare with another company or with "typical" figures from memory.
- The review's screen is three widgets: the KPI cards, the 12-month chart and
  the orders table. The product, customer and slow-mover lists are summarised in
  the text; the app may draw their tables too, so don't repeat their rows.
- Recommendations are suggestions. Don't record orders, change settings or
  contact anyone as part of the review.
