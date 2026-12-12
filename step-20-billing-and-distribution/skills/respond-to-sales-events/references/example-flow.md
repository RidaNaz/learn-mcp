# Example flow: from an event to a widget and a report task

A worked example for one company. The IDs, names and amounts are made up.

## 1. A large order arrives

The event (as the client receives it):

```json
{
  "eventId": "6f1c2a9e-4b7d-4e21-9a55-0c3d8e7f1a20",
  "name": "order.created",
  "timestamp": "2026-11-28T09:14:03.512000Z",
  "data": {
    "orderId": "SO-1042",
    "total": 184500,
    "currency": "PKR",
    "customerName": "Al-Noor Traders",
    "itemCount": 4,
    "orderedAt": "2026-11-28"
  }
}
```

What the model does:

1. `get_order` with `{ "order_ref": "SO-1042" }`: four lines, total PKR 184,500.
2. `get_company_settings`: the large-sale threshold is PKR 100,000, so this is
   a large sale.
3. `list_orders` with `{ "from": "2026-11-28", "to": "2026-11-28" }`: the
   ORDERS TABLE widget shows the day's orders, SO-1042 among them.
4. It tells the user: "Large order SO-1042 from Al-Noor Traders, PKR 184,500
   (4 lines). Your playbook asks for a manager's sign-off above PKR 150,000."

Nothing is changed. The user decides what to do about the sign-off.

## 2. The same order takes the month over its target

Because that order took November past the company's monthly sales target, a
second event follows:

```json
{
  "eventId": "0b9e7d14-2c3a-4f6b-8e1d-5a7c9f2e3b48",
  "name": "sales.threshold_reached",
  "timestamp": "2026-11-28T09:14:03.512000Z",
  "data": {
    "month": "2026-11",
    "total": 2015300,
    "threshold": 2000000,
    "currency": "PKR",
    "orderId": "SO-1042"
  }
}
```

What the model does:

1. `get_sales_summary` with `{ "group_by": "month" }`: the SALES CHART widget,
   with November's bar now past October's.
2. It tells the user: "November just passed its PKR 2,000,000 target, at
   PKR 2,015,300, with two days to go. Shall I build the November sales
   report?"
3. The user says "Yes".
4. `generate_sales_report` with `{ "from": "2026-11", "to": "2026-11" }`: a
   background TASK starts and the TASK STATUS widget tracks it. In an app
   without tasks, the model checks it with `get_report_status`.
5. When the report is done, a company admin approves it with `approve_report`.
   The model never approves it for them.

## 3. If the event arrives twice

Delivery is at least once, so the same `eventId` can arrive again. The model
has already handled it in this conversation, so it ignores the copy: no second
table, chart or report offer.
